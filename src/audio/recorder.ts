const TARGET_SAMPLE_RATE = 16000;
const SILENCE_THRESHOLD_INT16 = 65; // ~0.002 full-scale (-54 dBFS)
const TRIM_PAD_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.15); // 150ms safety pad on leading/trailing speech

const WORKLET_PROCESSOR_SOURCE = `
class OpenHandyCaptureProcessor extends AudioWorkletProcessor {
  process(inputs, outputs) {
    // Zero outputs so mic audio never loops back to speakers
    for (let o = 0; o < outputs.length; o++) {
      for (let c = 0; c < outputs[o].length; c++) {
        outputs[o][c].fill(0);
      }
    }
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const copy = new Float32Array(input[0].length);
      copy.set(input[0]);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor('openhandy-capture-processor', OpenHandyCaptureProcessor);
`;

export interface StartRecordingOptions {
  liveStream?: boolean;
  deviceId?: string;
  compressRestAudio?: boolean;
}

export interface StopRecordingResult {
  arrayBuffer: ArrayBuffer;
  mimeType: string;
  durationSeconds: number;
  isSilent: boolean;
}

function pickCompressedMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  // Prefer Ogg Opus (universally supported by MAI 2.5, Whisper, Deepgram, Gemini), then WebM Opus
  const candidates = [
    'audio/ogg;codecs=opus',
    'audio/webm;codecs=opus',
    'audio/webm',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return null;
}

export class AudioRecorder {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private workletLoaded = false;
  private source: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private mute: GainNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private compressedChunks: Blob[] = [];
  private compressedMimeType: string | null = null;
  private compressedStopPromise: Promise<Blob | null> | null = null;
  private pcmChunks: Int16Array[] = [];
  private totalSamples = 0;
  private peakAbsInt16 = 0;
  private startTime = 0;
  private sampleRate = TARGET_SAMPLE_RATE;
  private active = false;
  private liveStreamEnabled = false;
  private onLevelUpdate?: (level: number) => void;
  private onPcmChunk?: (pcm16: ArrayBuffer) => void;
  private onStreamEnded?: () => void;

  constructor(
    onLevelUpdate?: (level: number) => void,
    onPcmChunk?: (pcm16: ArrayBuffer) => void,
    onStreamEnded?: () => void
  ) {
    this.onLevelUpdate = onLevelUpdate;
    this.onPcmChunk = onPcmChunk;
    this.onStreamEnded = onStreamEnded;
  }

  public isActive(): boolean {
    return this.active;
  }

  public async start(options?: StartRecordingOptions): Promise<void> {
    if (this.active) return;
    this.pcmChunks = [];
    this.compressedChunks = [];
    this.compressedMimeType = null;
    this.compressedStopPromise = null;
    this.totalSamples = 0;
    this.peakAbsInt16 = 0;
    this.liveStreamEnabled = Boolean(options?.liveStream);

    try {
      await this.openStream(options?.deviceId, Boolean(options?.compressRestAudio));
      this.startTime = Date.now();
    } catch (err) {
      this.cleanup();
      throw err;
    }
  }

  private async acquireMicStream(deviceId?: string): Promise<MediaStream> {
    const baseConstraints: MediaTrackConstraints = {
      channelCount: 1,
      sampleRate: TARGET_SAMPLE_RATE,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    if (deviceId && deviceId.trim()) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...baseConstraints, deviceId: { exact: deviceId.trim() } },
        });
      } catch {
        // Selected device may have been unplugged — fall back to system default mic
      }
    }

    return await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
  }

  private handleAudioFrame(channel: Float32Array) {
    if (!this.active || channel.length === 0) return;

    const resampled =
      this.sampleRate === TARGET_SAMPLE_RATE
        ? channel
        : downsampleBuffer(channel, this.sampleRate, TARGET_SAMPLE_RATE);

    if (resampled.length === 0) return;

    const pcm = quantizeWithMetrics(resampled);
    this.pcmChunks.push(pcm.data);
    this.totalSamples += pcm.data.length;
    if (pcm.peakAbs > this.peakAbsInt16) {
      this.peakAbsInt16 = pcm.peakAbs;
    }

    if (this.onLevelUpdate) {
      this.onLevelUpdate(Math.min(1, pcm.rms * 5));
    }

    if (this.liveStreamEnabled && this.onPcmChunk) {
      this.onPcmChunk(pcm.data.buffer as ArrayBuffer);
    }
  }

  private async openStream(deviceId?: string, compressRestAudio: boolean = false): Promise<void> {
    this.mediaStream = await this.acquireMicStream(deviceId);

    // Optional parallel Opus compression for 8-10x smaller REST STT payloads
    if (compressRestAudio && !this.liveStreamEnabled) {
      const mime = pickCompressedMimeType();
      if (mime) {
        try {
          const recorder = new MediaRecorder(this.mediaStream, {
            mimeType: mime,
            audioBitsPerSecond: 32_000,
          });
          this.compressedMimeType = mime;
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) this.compressedChunks.push(e.data);
          };
          this.compressedStopPromise = new Promise<Blob | null>((resolve) => {
            recorder.onstop = () => {
              resolve(
                this.compressedChunks.length > 0
                  ? new Blob(this.compressedChunks, { type: mime })
                  : null
              );
            };
            recorder.onerror = () => resolve(null);
          });
          recorder.start(250);
          this.mediaRecorder = recorder;
        } catch {
          this.mediaRecorder = null;
          this.compressedMimeType = null;
          this.compressedStopPromise = null;
        }
      }
    }

    const audioContext = await this.ensureContext();
    this.source = audioContext.createMediaStreamSource(this.mediaStream);
    this.mute = audioContext.createGain();
    this.mute.gain.setValueAtTime(0, audioContext.currentTime);
    this.mute.gain.value = 0;

    // Prefer off-main-thread AudioWorkletNode; fall back cleanly to ScriptProcessorNode
    const useWorklet = await this.tryAttachWorklet(audioContext);
    if (!useWorklet) {
      const bufferSize = this.sampleRate <= 16000 ? 2048 : 4096;
      this.processor = audioContext.createScriptProcessor(bufferSize, 1, 1);
      this.processor.onaudioprocess = (event) => {
        for (let i = 0; i < event.outputBuffer.numberOfChannels; i++) {
          event.outputBuffer.getChannelData(i).fill(0);
        }
        this.handleAudioFrame(event.inputBuffer.getChannelData(0));
      };
      this.source.connect(this.processor);
      this.processor.connect(this.mute);
      this.mute.connect(audioContext.destination);
    }

    this.active = true;
  }

  private async tryAttachWorklet(audioContext: AudioContext): Promise<boolean> {
    if (!audioContext.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      return false;
    }
    try {
      if (!this.workletLoaded) {
        const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await audioContext.audioWorklet.addModule(url);
          this.workletLoaded = true;
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      const worklet = new AudioWorkletNode(audioContext, 'openhandy-capture-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      worklet.port.onmessage = (event) => {
        if (event.data instanceof Float32Array) {
          this.handleAudioFrame(event.data);
        }
      };
      this.workletNode = worklet;
      this.source!.connect(worklet);
      worklet.connect(this.mute!);
      this.mute!.connect(audioContext.destination);
      return true;
    } catch {
      return false;
    }
  }

  public async stop(): Promise<StopRecordingResult> {
    const durationSeconds = this.startTime > 0 ? Math.max(0.1, (Date.now() - this.startTime) / 1000) : 0;
    const isSilent = this.totalSamples === 0 || this.peakAbsInt16 < SILENCE_THRESHOLD_INT16;
    const wasStreaming = this.liveStreamEnabled;
    const mergedPcm = this.mergePcmChunks();

    const recorder = this.mediaRecorder;
    const stopPromise = this.compressedStopPromise;
    const compressedMime = this.compressedMimeType;
    this.mediaRecorder = null;
    this.compressedStopPromise = null;
    this.compressedMimeType = null;

    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* ignore */ }
    }

    this.cleanup();

    if (wasStreaming && !isSilent) {
      this.onStreamEnded?.();
    }

    // Use Opus compressed payload for REST when smaller & valid (saves 8-10x bandwidth)
    if (!isSilent && stopPromise && compressedMime) {
      const compressedBlob = await Promise.race([
        stopPromise,
        new Promise<null>((r) => setTimeout(() => r(null), 600)),
      ]);
      if (compressedBlob && compressedBlob.size > 200) {
        const compressedBuf = await compressedBlob.arrayBuffer();
        const wavSize = 44 + mergedPcm.byteLength;
        if (compressedBuf.byteLength < wavSize) {
          return {
            arrayBuffer: compressedBuf,
            mimeType: compressedMime,
            durationSeconds,
            isSilent,
          };
        }
      }
    }

    const trimmedPcm = isSilent ? mergedPcm : trimSilencePcm(mergedPcm, TARGET_SAMPLE_RATE);
    return {
      arrayBuffer: encodeWavFromPcm(trimmedPcm, TARGET_SAMPLE_RATE),
      mimeType: 'audio/wav',
      durationSeconds,
      isSilent,
    };
  }

  public discard(): void {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try { this.mediaRecorder.stop(); } catch { /* ignore */ }
    }
    this.mediaRecorder = null;
    this.compressedChunks = [];
    this.compressedStopPromise = null;
    this.compressedMimeType = null;
    this.cleanup();
  }

  public dispose(): void {
    this.discard();
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
    }
    this.audioContext = null;
    this.workletLoaded = false;
  }

  private mergePcmChunks(): Int16Array {
    const merged = new Int16Array(this.totalSamples);
    let offset = 0;
    for (const chunk of this.pcmChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.pcmChunks = [];
    this.totalSamples = 0;
    return merged;
  }

  private async ensureContext(): Promise<AudioContext> {
    if (this.audioContext && this.audioContext.state !== 'closed') {
      try {
        if (this.audioContext.state !== 'running') {
          await this.audioContext.resume();
        }
        this.sampleRate = this.audioContext.sampleRate;
        return this.audioContext;
      } catch {
        try { await this.audioContext.close(); } catch { /* ignore */ }
        this.audioContext = null;
        this.workletLoaded = false;
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      this.audioContext = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
    } catch {
      this.audioContext = new AudioCtx();
    }
    this.workletLoaded = false;
    this.sampleRate = this.audioContext.sampleRate;
    if (this.audioContext.state !== 'running') {
      await this.audioContext.resume();
    }
    return this.audioContext;
  }

  private cleanup() {
    this.active = false;
    this.liveStreamEnabled = false;
    try { this.source?.disconnect(); } catch { /* already disconnected */ }
    try { this.workletNode?.disconnect(); } catch { /* already disconnected */ }
    try { this.processor?.disconnect(); } catch { /* already disconnected */ }
    try { this.mute?.disconnect(); } catch { /* already disconnected */ }
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
    }
    if (this.processor) {
      this.processor.onaudioprocess = null;
    }
    this.source = null;
    this.workletNode = null;
    this.processor = null;
    this.mute = null;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    this.pcmChunks = [];
    this.totalSamples = 0;
    if (this.audioContext && this.audioContext.state === 'running') {
      this.audioContext.suspend().catch(() => {});
    }
  }
}

function downsampleBuffer(buffer: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (outputRate >= inputRate) return buffer;
  const ratio = inputRate / outputRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function quantizeWithMetrics(samples: Float32Array): { data: Int16Array; rms: number; peakAbs: number } {
  const pcm = new Int16Array(samples.length);
  let sumSq = 0;
  let peakAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    sumSq += s * s;
    const v = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    pcm[i] = v;
    const abs = v < 0 ? -v : v;
    if (abs > peakAbs) peakAbs = abs;
  }
  const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
  return { data: pcm, rms, peakAbs };
}

export function trimSilencePcm(
  pcm: Int16Array,
  sampleRate: number = TARGET_SAMPLE_RATE,
  threshold: number = SILENCE_THRESHOLD_INT16
): Int16Array {
  if (pcm.length === 0) return pcm;
  const pad = Math.round(sampleRate * 0.15) || TRIM_PAD_SAMPLES;

  let firstActive = -1;
  for (let i = 0; i < pcm.length; i++) {
    const abs = pcm[i] < 0 ? -pcm[i] : pcm[i];
    if (abs >= threshold) {
      firstActive = i;
      break;
    }
  }
  if (firstActive === -1) return pcm;

  let lastActive = firstActive;
  for (let i = pcm.length - 1; i >= firstActive; i--) {
    const abs = pcm[i] < 0 ? -pcm[i] : pcm[i];
    if (abs >= threshold) {
      lastActive = i;
      break;
    }
  }

  const start = Math.max(0, firstActive - pad);
  const end = Math.min(pcm.length, lastActive + pad + 1);
  if (start === 0 && end === pcm.length) return pcm;
  return pcm.subarray(start, end);
}

function encodeWavFromPcm(pcm: Int16Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  new Uint8Array(buffer).set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return buffer;
}
