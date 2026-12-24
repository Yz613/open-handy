import { AppSettings, STTProviderId } from './types';
import { gatewayApiKey } from '../env';
import {
  fetchWithTimeout,
  cleanErrorSnippet,
  audioExtensionForMime,
  extractWavPcm,
  deriveVercelTranscriptionUrls,
  buildCloudflareAiUrl,
  extractGeminiResponseText,
} from './http';

export interface STTResult {
  text: string;
  provider: STTProviderId;
  model: string;
  detectedLanguage?: string;
}

function getVocabularyTerms(settings: AppSettings, maxTerms: number): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const entry of settings.vocabulary || []) {
    const candidate = (entry.replacement || entry.term || '').trim();
    if (!candidate) continue;
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(candidate);
    if (terms.length >= maxTerms) break;
  }
  return terms;
}

/**
 * Builds MAI-Transcribe-2.5 providerOptions for Vercel AI Gateway:
 * - Up to 10,000 custom bias keywords
 * - Preferred language (when not 'auto')
 * - Clean vs Verbatim style (synced with preset when 'auto')
 * - Speaker diarization (when enabled)
 */
export function buildMaiProviderOptions(settings: AppSettings): Record<string, any> | undefined {
  const azureOpts: Record<string, any> = {};
  const keywords = getVocabularyTerms(settings, 10_000);
  if (keywords.length > 0) {
    azureOpts.keywords = keywords;
    azureOpts.phraseList = { phrases: keywords };
  }

  const lang = (settings.language || 'auto').trim();
  if (lang && lang !== 'auto') {
    azureOpts.language = lang;
  }

  const resolvedStyle =
    settings.maiStyle === 'verbatim' || (settings.maiStyle === 'auto' && settings.activePresetId === 'raw')
      ? 'verbatim'
      : settings.maiStyle === 'clean' || (settings.maiStyle === 'auto' && settings.activePresetId === 'clean')
        ? 'clean'
        : undefined;

  if (resolvedStyle) {
    azureOpts.style = resolvedStyle;
    azureOpts.verbatim = resolvedStyle === 'verbatim';
  }

  if (settings.maiDiarization) {
    azureOpts.diarization = { enabled: true };
  }

  if (Object.keys(azureOpts).length === 0) return undefined;
  return { azure: azureOpts };
}

export function sttProviderConfigured(settings: AppSettings): boolean {
  switch (settings.activeSttProvider) {
    case 'azure':
      return Boolean(settings.azure.endpoint.trim() && settings.azure.apiKey.trim());
    case 'vercel':
      return Boolean(gatewayApiKey(settings.vercel.apiKey));
    case 'groq':
      return Boolean(settings.groq.apiKey.trim());
    case 'openai':
      return Boolean(settings.openai.apiKey.trim());
    case 'gemini':
      return Boolean(settings.gemini.apiKey.trim());
    case 'deepgram':
      return Boolean(settings.deepgram.apiKey.trim());
    case 'cloudflare':
      return Boolean(settings.cloudflare.accountId.trim() && settings.cloudflare.apiToken.trim());
    case 'custom':
      return Boolean(settings.custom.baseUrl.trim());
    case 'local':
      return false;
    default:
      return false;
  }
}

export async function transcribeAudio(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const provider = settings.activeSttProvider;

  switch (provider) {
    case 'azure':
      return await transcribeWithAzure(audioBuffer, mimeType, settings);
    case 'vercel':
      return await transcribeWithVercel(audioBuffer, mimeType, settings);
    case 'groq':
      return await transcribeWithGroq(audioBuffer, mimeType, settings);
    case 'openai':
      return await transcribeWithOpenAI(audioBuffer, mimeType, settings);
    case 'gemini':
      return await transcribeWithGemini(audioBuffer, mimeType, settings);
    case 'deepgram':
      return await transcribeWithDeepgram(audioBuffer, mimeType, settings);
    case 'cloudflare':
      return await transcribeWithCloudflare(audioBuffer, mimeType, settings);
    case 'custom':
      return await transcribeWithCustom(audioBuffer, mimeType, settings);
    default:
      throw new Error(`Unsupported STT provider: ${provider}`);
  }
}

// 1. Azure OpenAI Whisper
async function transcribeWithAzure(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const endpoint = settings.azure.endpoint.trim();
  const apiKey = settings.azure.apiKey.trim();
  const deployment = (settings.azure.deployment || 'whisper').trim();
  const apiVersion = (settings.azure.apiVersion || '2024-06-01').trim();
  if (!endpoint || !apiKey) {
    throw new Error('Azure endpoint and API Key are required in Settings.');
  }

  const cleanEndpoint = endpoint.replace(/\/+$/, '');
  const url = `${cleanEndpoint}/openai/deployments/${encodeURIComponent(deployment)}/audio/transcriptions?api-version=${encodeURIComponent(apiVersion)}`;

  const extension = audioExtensionForMime(mimeType);
  const blob = new Blob([audioBuffer], { type: mimeType });

  const formData = new FormData();
  formData.append('file', blob, `dictation.${extension}`);
  formData.append('model', deployment);
  formData.append('response_format', 'json');
  const lang = (settings.language || 'auto').trim();
  if (lang && lang !== 'auto') formData.append('language', lang.split('-')[0]);
  const vocab = getVocabularyTerms(settings, 150);
  if (vocab.length > 0) formData.append('prompt', vocab.join(', '));

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'api-key': apiKey,
      },
      body: formData,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Azure Whisper error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'azure',
    model: deployment,
  };
}

const MAI_TRANSCRIBE_MODEL = 'microsoft/mai-transcribe-2.5';
const MAI_STREAMING_MODEL = 'microsoft/mai-transcribe-2-streaming';
const MAX_WS_AUDIO_FRAME_BYTES = 32768;
const MAX_PENDING_WS_BYTES = 10 * 1024 * 1024; // 10 MB cap against unbounded queueing

function transcriptionMediaType(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'audio/mpeg';
  if (lower.includes('flac')) return 'audio/flac';
  if (lower.includes('ogg') || lower.includes('opus')) return 'audio/ogg';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'audio/mp4';
  return 'audio/wav';
}

export function resolveVercelStreamingModel(configuredRaw?: string): string | null {
  const configured = (configuredRaw || '').trim();
  if (configured === MAI_STREAMING_MODEL) {
    return MAI_STREAMING_MODEL;
  }
  if (configured === 'xai/grok-stt' || configured === 'spacexai/grok-stt') {
    return 'spacexai/grok-stt';
  }
  if (
    configured === 'openai/gpt-realtime-whisper' ||
    configured === 'google/gemini-3.5-transcribe-live' ||
    configured.endsWith('-streaming') ||
    configured.endsWith('-live')
  ) {
    return configured;
  }
  return null;
}

export class VercelLiveTranscriptionSession {
  private ws: WebSocket | null = null;
  private isOpen = false;
  private hasFailed = false;
  private failureReason = '';
  private audioDoneSent = false;
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private sentBytes = 0;
  private finalSegments: string[] = [];
  private latestPartial = '';
  private finishedText: string | null = null;
  private finishPromise: Promise<STTResult> | null = null;
  private finishResolver: ((res: STTResult) => void) | null = null;
  private finishRejecter: ((err: Error) => void) | null = null;
  private onPartial?: (text: string) => void;
  public readonly model: string;

  constructor(
    apiKey: string,
    model: string,
    sampleRate: number = 16000,
    wsBaseUrl: string = 'wss://ai-gateway.vercel.sh/v4/ai/transcription-model',
    onPartial?: (text: string) => void
  ) {
    this.model = model;
    this.onPartial = onPartial;
    const url = `${wsBaseUrl}?ai-model-id=${encodeURIComponent(model)}`;
    const protocols = ['ai-gateway-transcription.v1', `ai-gateway-auth.${apiKey}`];

    try {
      this.ws = new WebSocket(url, protocols);
    } catch (err: any) {
      this.fail(err?.message || 'Failed to construct WebSocket');
      return;
    }

    this.ws.onopen = () => {
      if (!this.ws || this.hasFailed) return;
      this.isOpen = true;
      try {
        this.ws.send(
          JSON.stringify({
            type: 'transcription-stream.start',
            inputAudioFormat: { type: 'audio/pcm', rate: sampleRate },
          })
        );
        for (const chunk of this.pendingChunks) {
          this.sendRawChunk(chunk);
        }
        this.pendingChunks = [];
        this.pendingBytes = 0;
        if (this.audioDoneSent) {
          this.ws.send(JSON.stringify({ type: 'transcription-stream.audio-done' }));
        }
      } catch (err: any) {
        this.fail(err?.message || 'Failed to send WebSocket start frame');
      }
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'transcript-partial' && typeof msg.text === 'string') {
          this.latestPartial = msg.text;
          const live = this.collectTranscript();
          if (live && this.onPartial) this.onPartial(live);
        } else if (msg.type === 'transcript-final' && typeof msg.text === 'string') {
          if (msg.text.trim()) this.finalSegments.push(msg.text.trim());
          this.latestPartial = '';
          const live = this.collectTranscript();
          if (live && this.onPartial) this.onPartial(live);
        } else if (msg.type === 'finish') {
          const text =
            typeof msg.text === 'string' && msg.text.trim()
              ? msg.text.trim()
              : this.collectTranscript();
          this.finishedText = text;
          this.resolveFinish(text);
          this.cleanup();
        } else if (msg.type === 'error') {
          const errMsg =
            msg.error?.message ||
            (typeof msg.error === 'string' ? msg.error : 'Vercel streaming transcription error');
          this.fail(errMsg);
        }
      } catch {
        // Ignore non-JSON frames
      }
    };

    this.ws.onerror = () => {
      this.fail('WebSocket connection error on Vercel AI Gateway');
    };

    this.ws.onclose = () => {
      if (this.finishedText === null && !this.hasFailed) {
        const fallbackText = this.collectTranscript();
        if (fallbackText && this.audioDoneSent) {
          this.finishedText = fallbackText;
          this.resolveFinish(fallbackText);
        } else {
          this.fail('WebSocket closed before transcription completed');
        }
      }
    };
  }

  private collectTranscript(): string {
    const parts = [...this.finalSegments];
    const partial = this.latestPartial.trim();
    if (partial) parts.push(partial);
    return parts.join(' ').trim();
  }

  private sendRawChunk(chunk: Buffer) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (let offset = 0; offset < chunk.length; offset += MAX_WS_AUDIO_FRAME_BYTES) {
      this.ws.send(chunk.subarray(offset, offset + MAX_WS_AUDIO_FRAME_BYTES));
    }
  }

  public pushPcmChunk(chunk: Buffer) {
    if (this.hasFailed || this.audioDoneSent || chunk.length === 0) return;
    this.sentBytes += chunk.length;
    if (this.isOpen && this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.sendRawChunk(chunk);
      } catch (err: any) {
        this.fail(err?.message || 'Failed to send audio frame');
      }
    } else {
      if (this.pendingBytes + chunk.length > MAX_PENDING_WS_BYTES) {
        this.fail('Live stream buffer limit exceeded before socket connected');
        return;
      }
      this.pendingChunks.push(chunk);
      this.pendingBytes += chunk.length;
    }
  }

  public finish(timeoutMs: number = 5000): Promise<STTResult> {
    if (this.finishPromise) {
      return this.finishPromise;
    }
    if (this.hasFailed) {
      return Promise.reject(new Error(this.failureReason || 'Live stream failed'));
    }
    if (this.sentBytes < 500) {
      this.cleanup();
      return Promise.reject(new Error('Insufficient live audio bytes streamed'));
    }
    if (this.finishedText !== null) {
      return Promise.resolve({
        text: this.finishedText,
        provider: 'vercel',
        model: this.model,
      });
    }

    this.audioDoneSent = true;
    if (this.isOpen && this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'transcription-stream.audio-done' }));
      } catch (err: any) {
        this.fail(err?.message || 'Failed to send audio-done frame');
        return Promise.reject(new Error(this.failureReason));
      }
    }

    this.finishPromise = new Promise<STTResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const partial = this.collectTranscript();
        this.cleanup();
        if (partial) {
          resolve({ text: partial, provider: 'vercel', model: this.model });
        } else {
          reject(new Error('Vercel streaming transcription timed out'));
        }
      }, timeoutMs);

      this.finishResolver = (res) => {
        clearTimeout(timer);
        resolve(res);
      };
      this.finishRejecter = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    return this.finishPromise;
  }

  private resolveFinish(text: string) {
    if (this.finishResolver) {
      const resolve = this.finishResolver;
      this.finishResolver = null;
      this.finishRejecter = null;
      resolve({ text, provider: 'vercel', model: this.model });
    }
  }

  private fail(reason: string) {
    if (this.hasFailed) return;
    this.hasFailed = true;
    this.failureReason = reason;
    this.cleanup();
    if (this.finishRejecter) {
      const reject = this.finishRejecter;
      this.finishResolver = null;
      this.finishRejecter = null;
      reject(new Error(reason));
    }
  }

  public cancel() {
    this.fail('Live transcription cancelled');
  }

  private cleanup() {
    this.pendingChunks = [];
    this.pendingBytes = 0;
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.close(1000);
        }
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }
}

export function createVercelLiveSession(
  settings: AppSettings,
  onPartial?: (text: string) => void
): VercelLiveTranscriptionSession | null {
  if (settings.activeSttProvider !== 'vercel') return null;
  const apiKey = gatewayApiKey(settings.vercel.apiKey);
  if (!apiKey) return null;
  const streamingModel = resolveVercelStreamingModel(settings.vercel.sttModel);
  if (!streamingModel) return null;
  const { wsUrl } = deriveVercelTranscriptionUrls(settings.vercel.baseUrl);
  return new VercelLiveTranscriptionSession(apiKey, streamingModel, 16000, wsUrl, onPartial);
}

// 2. Vercel AI Gateway — Microsoft MAI Transcribe (MAI 2.5 REST default + WebSocket streaming)
async function transcribeWithVercel(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const apiKey = gatewayApiKey(settings.vercel.apiKey);
  if (!apiKey) {
    throw new Error('Set your Vercel AI Gateway key in Settings or AI_GATEWAY_API_KEY in .env.');
  }

  const configured = (settings.vercel.sttModel || '').trim();
  const streamingModel = resolveVercelStreamingModel(configured);
  const { restUrl, wsUrl } = deriveVercelTranscriptionUrls(settings.vercel.baseUrl);

  // Fast path for explicit streaming models using properly parsed RIFF/WAVE PCM payload
  const parsedWav = mimeType.toLowerCase().includes('wav') ? extractWavPcm(audioBuffer) : null;
  if (streamingModel && parsedWav) {
    try {
      const session = new VercelLiveTranscriptionSession(apiKey, streamingModel, parsedWav.sampleRate, wsUrl);
      session.pushPcmChunk(parsedWav.pcm);
      return await session.finish(8000);
    } catch (wsErr) {
      console.warn('Vercel WebSocket transcription failed, falling back to REST:', wsErr);
    }
  }

  // REST path (default for MAI-Transcribe-2.5 and non-streaming models, or WebSocket fallback)
  const restModel =
    !configured || configured === 'whisper-1' || configured === MAI_STREAMING_MODEL
      ? MAI_TRANSCRIBE_MODEL
      : configured;

  const requestBody: Record<string, any> = {
    audio: audioBuffer.toString('base64'),
    mediaType: transcriptionMediaType(mimeType),
  };
  const providerOptions = buildMaiProviderOptions(settings);
  if (providerOptions) {
    requestBody.providerOptions = providerOptions;
  }

  const response = await fetchWithTimeout(
    restUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'ai-gateway-protocol-version': '0.0.1',
        'ai-transcription-model-specification-version': '4',
        'ai-model-id': restModel,
      },
      body: JSON.stringify(requestBody),
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Vercel Gateway STT error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as { text?: string; language?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'vercel',
    model: restModel,
    detectedLanguage: data.language,
  };
}

// 3. Groq Whisper (Ultra Fast)
async function transcribeWithGroq(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const apiKey = settings.groq.apiKey.trim();
  const model = (settings.groq.sttModel || 'whisper-large-v3-turbo').trim();
  if (!apiKey) {
    throw new Error('Groq API Key is required in Settings.');
  }

  const url = 'https://api.groq.com/openai/v1/audio/transcriptions';
  const extension = audioExtensionForMime(mimeType);
  const blob = new Blob([audioBuffer], { type: mimeType });

  const formData = new FormData();
  formData.append('file', blob, `dictation.${extension}`);
  formData.append('model', model);
  formData.append('response_format', 'json');
  const lang = (settings.language || 'auto').trim();
  if (lang && lang !== 'auto') formData.append('language', lang.split('-')[0]);
  const vocab = getVocabularyTerms(settings, 150);
  if (vocab.length > 0) formData.append('prompt', vocab.join(', '));

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Groq Whisper error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'groq',
    model,
  };
}

// 4. OpenAI Whisper
async function transcribeWithOpenAI(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const apiKey = settings.openai.apiKey.trim();
  const baseUrl = (settings.openai.baseUrl || '').trim();
  const model = (settings.openai.sttModel || 'whisper-1').trim();
  if (!apiKey) {
    throw new Error('OpenAI API Key is required in Settings.');
  }

  const cleanBase = baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://api.openai.com/v1';
  const url = `${cleanBase}/audio/transcriptions`;

  const extension = audioExtensionForMime(mimeType);
  const blob = new Blob([audioBuffer], { type: mimeType });

  const formData = new FormData();
  formData.append('file', blob, `dictation.${extension}`);
  formData.append('model', model);
  formData.append('response_format', 'json');
  const lang = (settings.language || 'auto').trim();
  if (lang && lang !== 'auto') formData.append('language', lang.split('-')[0]);
  const vocab = getVocabularyTerms(settings, 150);
  if (vocab.length > 0) formData.append('prompt', vocab.join(', '));

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI Whisper error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'openai',
    model,
  };
}

// 5. Google Gemini Multimodal Audio
async function transcribeWithGemini(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const apiKey = settings.gemini.apiKey.trim();
  const geminiModel = (settings.gemini.model || 'gemini-2.0-flash').trim();
  if (!apiKey) {
    throw new Error('Google Gemini API Key is required in Settings.');
  }

  // Send key via x-goog-api-key header rather than query string to avoid leaking secrets in logs
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;
  const base64Audio = audioBuffer.toString('base64');

  const lang = (settings.language || 'auto').trim();
  const vocab = getVocabularyTerms(settings, 150);
  const instructionParts = [
    'Transcribe the following spoken audio accurately. Output ONLY the raw transcript with no intro, explanations, or quotes.',
  ];
  if (lang && lang !== 'auto') {
    instructionParts.push(`Expected spoken language: ${lang}.`);
  }
  if (vocab.length > 0) {
    instructionParts.push(`Prefer these exact spellings for domain terms/names: ${vocab.join(', ')}.`);
  }

  const payload = {
    contents: [
      {
        parts: [
          {
            text: instructionParts.join(' '),
          },
          {
            inline_data: {
              mime_type: mimeType.split(';')[0],
              data: base64Audio,
            },
          },
        ],
      },
    ],
  };

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini Audio error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractGeminiResponseText(data);
  if (extracted.blockReason && !extracted.text) {
    throw new Error(`Gemini blocked transcription (${extracted.blockReason})`);
  }

  return {
    text: extracted.text,
    provider: 'gemini',
    model: geminiModel,
  };
}

// 6. Deepgram Nova
async function transcribeWithDeepgram(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const apiKey = settings.deepgram.apiKey.trim();
  const deepgramModel = (settings.deepgram.model || 'nova-2').trim();
  if (!apiKey) {
    throw new Error('Deepgram API Key is required in Settings.');
  }

  const cleanMime = mimeType.split(';')[0];
  const params = new URLSearchParams({
    model: deepgramModel,
    smart_format: 'true',
    punctuate: 'true',
  });
  const lang = (settings.language || 'auto').trim();
  if (lang && lang !== 'auto') {
    params.set('language', lang);
  } else {
    params.set('detect_language', 'true');
  }
  if (settings.maiDiarization) {
    params.set('diarize', 'true');
  }
  const vocab = getVocabularyTerms(settings, 50);
  for (const term of vocab) {
    params.append(deepgramModel.includes('nova-3') ? 'keyterm' : 'keywords', term);
  }
  const url = `https://api.deepgram.com/v1/listen?${params.toString()}`;

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': cleanMime,
      },
      body: audioBuffer,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Deepgram error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const transcript =
    data?.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || '';

  return {
    text: transcript,
    provider: 'deepgram',
    model: deepgramModel,
  };
}

// 7. Custom OpenAI-Compatible STT
async function transcribeWithCustom(
  audioBuffer: Buffer,
  mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const baseUrl = settings.custom.baseUrl.trim();
  const apiKey = settings.custom.apiKey.trim();
  const model = (settings.custom.sttModel || 'whisper').trim();
  const customHeaders = settings.custom.customHeaders;
  if (!baseUrl) {
    throw new Error('Custom Provider Base URL is required in Settings.');
  }

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const url = `${cleanBase}/audio/transcriptions`;

  const extension = audioExtensionForMime(mimeType);
  const blob = new Blob([audioBuffer], { type: mimeType });

  const formData = new FormData();
  formData.append('file', blob, `dictation.${extension}`);
  formData.append('model', model);
  formData.append('response_format', 'json');

  const headers: Record<string, string> = {
    ...(customHeaders || {}),
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers,
      body: formData,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Custom STT error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as { text?: string };
  return {
    text: (data.text || '').trim(),
    provider: 'custom',
    model,
  };
}

// 8. Cloudflare Workers AI Whisper
async function transcribeWithCloudflare(
  audioBuffer: Buffer,
  _mimeType: string,
  settings: AppSettings
): Promise<STTResult> {
  const accountId = settings.cloudflare.accountId.trim();
  const apiToken = settings.cloudflare.apiToken.trim();
  const model = (settings.cloudflare.sttModel || '@cf/openai/whisper').trim();
  const gatewayUrl = settings.cloudflare.gatewayUrl;
  if (!accountId || !apiToken) {
    throw new Error('Cloudflare Account ID and API Token are required in Settings.');
  }

  const url = buildCloudflareAiUrl(accountId, model, gatewayUrl);
  // Cloudflare's @cf/openai/whisper-large-v3-turbo expects base64 JSON; classic @cf/openai/whisper accepts raw binary.
  const isBase64Model = model.toLowerCase().includes('turbo');

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': isBase64Model ? 'application/json' : 'application/octet-stream',
      },
      body: isBase64Model
        ? JSON.stringify({ audio: audioBuffer.toString('base64') })
        : audioBuffer,
    },
    { timeoutMs: 30_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Cloudflare Workers AI error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as {
    result?: { text?: string };
    text?: string;
    success?: boolean;
    errors?: any[];
  };

  if (data.success === false && data.errors && data.errors.length > 0) {
    const errMsg = data.errors.map((e: any) => e.message || JSON.stringify(e)).join(', ');
    throw new Error(`Cloudflare error: ${cleanErrorSnippet(errMsg)}`);
  }

  return {
    text: (data.result?.text || data.text || '').trim(),
    provider: 'cloudflare',
    model,
  };
}
