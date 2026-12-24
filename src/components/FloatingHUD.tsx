import React, { useEffect, useState, useRef } from 'react';
import { Loader2, Sparkles, Check, AlertCircle, Square, X } from 'lucide-react';
import { AudioRecorder } from '../audio/recorder';
import {
  playStartChime,
  playStopChime,
  playSuccessChime,
  playErrorChime,
  setSoundEffectsEnabled,
} from '../audio/soundEffects';

interface HUDState {
  status: 'idle' | 'listening' | 'transcribing' | 'polishing' | 'pasted' | 'copied' | 'error';
  elapsedSeconds?: number;
  partialText?: string;
  providerName?: string;
  presetName?: string;
  previewText?: string;
  message?: string;
}

const WAVE_WEIGHTS = [0.4, 0.7, 1, 0.8, 0.5];

function waveHeights(level: number): number[] {
  return WAVE_WEIGHTS.map((weight) => {
    const scale = Math.max(0.2, Math.min(1, level * 2.2 * weight + 0.15));
    return Math.round(scale * 18);
  });
}

export const FloatingHUD: React.FC = () => {
  const [hudState, setHudState] = useState<HUDState>({ status: 'idle' });
  const recorderRef = useRef<AudioRecorder | null>(null);
  const opRef = useRef<Promise<void>>(Promise.resolve());
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  const heightsRef = useRef<number[]>(waveHeights(0));

  useEffect(() => {
    if (!window.electronAPI) return;

    const applyLevel = (level: number) => {
      const heights = waveHeights(level);
      heightsRef.current = heights;
      for (let i = 0; i < heights.length; i++) {
        const bar = barRefs.current[i];
        if (bar) bar.style.height = `${heights[i]}px`;
      }
    };

    window.electronAPI.getSettings().then((settings) => {
      if (settings) {
        setSoundEffectsEnabled(Boolean(settings.soundEffects));
      }
    }).catch(() => {});

    const unsubSettings = window.electronAPI.onSettingsChanged?.((settings) => {
      if (settings) {
        setSoundEffectsEnabled(Boolean(settings.soundEffects));
      }
    });

    recorderRef.current = new AudioRecorder(
      applyLevel,
      (pcm16) => {
        window.electronAPI.sendLiveAudioChunk?.(pcm16);
      },
      () => {
        window.electronAPI.finishLiveAudio?.();
      }
    );

    const enqueue = (job: () => Promise<void>) => {
      opRef.current = opRef.current.then(job).catch((err) => {
        console.error('Recording pipeline error:', err);
      });
    };

    const unsubStart = window.electronAPI.onStartRecording((payload) => {
      enqueue(async () => {
        try {
          playStartChime();
          await recorderRef.current?.start({
            liveStream: Boolean(payload?.liveStream),
            deviceId: payload?.deviceId,
            compressRestAudio: Boolean(payload?.compressRestAudio),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Microphone unavailable';
          window.electronAPI.reportRecordingError(message);
        }
      });
    });

    const unsubStop = window.electronAPI.onStopRecording(() => {
      enqueue(async () => {
        const recorder = recorderRef.current;
        if (!recorder?.isActive()) {
          window.electronAPI.reportRecordingError('No audio was captured.');
          return;
        }
        try {
          playStopChime();
          const { arrayBuffer, mimeType, durationSeconds, isSilent } = await recorder.stop();
          if (isSilent) {
            window.electronAPI.reportRecordingError('No speech detected (microphone silent).');
            return;
          }
          await window.electronAPI.sendAudioChunk(arrayBuffer, mimeType, durationSeconds);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Could not finish the recording.';
          window.electronAPI.reportRecordingError(message);
        }
      });
    });

    const unsubCancel = window.electronAPI.onCancelRecording(() => {
      enqueue(async () => {
        recorderRef.current?.discard();
      });
    });

    const unsubHUD = window.electronAPI.onHUDStateChange((state: any) => {
      setHudState(state);
      if (state.status === 'pasted' || state.status === 'copied') {
        playSuccessChime();
      } else if (state.status === 'error') {
        playErrorChime();
      }
    });

    return () => {
      recorderRef.current?.dispose();
      recorderRef.current = null;
      unsubStart();
      unsubStop();
      unsubCancel();
      unsubHUD();
      unsubSettings?.();
    };
  }, []);

  if (hudState.status === 'idle') {
    return null;
  }

  const formatTime = (secs: number = 0) => {
    const mins = Math.floor(secs / 60);
    const remaining = secs % 60;
    return `${mins.toString().padStart(2, '0')}:${remaining.toString().padStart(2, '0')}`;
  };

  const renderWaveform = () => {
    return (
      <div className="flex items-center gap-1 h-5 px-1" aria-hidden="true">
        {WAVE_WEIGHTS.map((_, idx) => (
          <div
            key={idx}
            ref={(el) => {
              barRefs.current[idx] = el;
            }}
            className="w-1 bg-red-400 rounded-full transition-all duration-75"
            style={{ height: `${heightsRef.current[idx] ?? 4}px` }}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="animate-scale-in" role="status" aria-live={hudState.status === 'error' ? 'assertive' : 'polite'}>
      <div className="flex items-center gap-3 px-4 py-2.5 rounded-full bg-neutral-900/90 backdrop-blur-2xl border border-white/15 shadow-2xl text-white select-none">
        {hudState.status === 'listening' && (
          <>
            <div className="relative flex items-center justify-center" aria-hidden="true">
              <span className="absolute animate-ping inline-flex h-3 w-3 rounded-full bg-red-500 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500"></span>
            </div>

            {renderWaveform()}

            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-1.5 font-medium text-xs text-neutral-200">
                <span className="font-mono text-neutral-100">{formatTime(hudState.elapsedSeconds)}</span>
                <span className="text-neutral-400">•</span>
                <span className="text-neutral-300">Listening...</span>
              </div>
              {hudState.partialText && (
                <span className="text-[10px] text-cyan-300 max-w-[240px] truncate">
                  {hudState.partialText}
                </span>
              )}
            </div>

            <div className="ml-1 flex items-center gap-1">
              <button
                type="button"
                onClick={() => window.electronAPI.triggerToggleRecording()}
                className="p-1.5 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 transition-colors"
                aria-label="Stop and transcribe recording"
                title="Stop Recording"
              >
                <Square size={11} className="fill-current" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => window.electronAPI.triggerCancelRecording?.()}
                className="p-1.5 rounded-full bg-neutral-800/80 hover:bg-rose-600/30 text-neutral-400 hover:text-rose-300 transition-colors"
                aria-label="Cancel recording"
                title="Cancel Recording"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        {hudState.status === 'transcribing' && (
          <div className="flex items-center gap-2.5 py-0.5">
            <Loader2 size={16} className="animate-spin text-blue-400" aria-hidden="true" />
            <span className="text-xs font-medium text-neutral-200">
              {hudState.providerName === 'audio' ? (
                'Finishing recording...'
              ) : (
                <>
                  Transcribing with <span className="text-blue-300 font-semibold">{hudState.providerName}</span>...
                </>
              )}
            </span>
          </div>
        )}

        {hudState.status === 'polishing' && (
          <div className="flex items-center gap-2.5 py-0.5">
            <Sparkles size={16} className="text-purple-400 animate-pulse" aria-hidden="true" />
            <div className="flex flex-col">
              <span className="text-xs font-medium text-neutral-200">
                Polishing with <span className="text-purple-300 font-semibold">{hudState.providerName}</span>...
              </span>
              {hudState.presetName && (
                <span className="text-[10px] text-neutral-400">{hudState.presetName}</span>
              )}
            </div>
          </div>
        )}

        {hudState.status === 'pasted' && (
          <div className="flex items-center gap-2 py-0.5">
            <div className="h-5 w-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
              <Check size={13} strokeWidth={3} aria-hidden="true" />
            </div>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-emerald-400">Pasted!</span>
              {hudState.previewText && (
                <span className="text-[10px] text-neutral-300 max-w-[260px] truncate">
                  "{hudState.previewText}"
                </span>
              )}
            </div>
          </div>
        )}

        {hudState.status === 'copied' && (
          <div className="flex items-center gap-2 py-0.5">
            <div className="h-5 w-5 rounded-full bg-blue-500/20 text-blue-400 flex items-center justify-center">
              <Check size={13} strokeWidth={3} aria-hidden="true" />
            </div>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-blue-400">Copied to Clipboard</span>
              {hudState.previewText && (
                <span className="text-[10px] text-neutral-300 max-w-[260px] truncate">
                  "{hudState.previewText}"
                </span>
              )}
            </div>
          </div>
        )}

        {hudState.status === 'error' && (
          <div className="flex items-center gap-2 py-0.5">
            <div className="h-5 w-5 rounded-full bg-rose-500/20 text-rose-400 flex items-center justify-center shrink-0">
              <AlertCircle size={13} strokeWidth={2.5} aria-hidden="true" />
            </div>
            <span className="text-xs font-medium text-rose-300 max-w-[340px] truncate" title={hudState.message}>
              {hudState.message || 'Dictation failed'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
