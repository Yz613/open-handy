import React, { useEffect, useState, useRef } from 'react';
import { Keyboard, Shield, ArrowDownToLine, ExternalLink, Check, AlertTriangle, Code2, FolderOpen, Rocket, Mic } from 'lucide-react';
import { AppSettings, UsageStats } from '../../electron/providers/types';
import { HotkeyRecorder } from './HotkeyRecorder';
import { UsageMeter } from './UsageMeter';

interface GeneralSettingsProps {
  settings: AppSettings;
  onUpdate: (partial: Partial<AppSettings>) => void;
  onSettingsSynced?: (updated: AppSettings) => void;
}

export const GeneralSettings: React.FC<GeneralSettingsProps> = ({ settings, onUpdate, onSettingsSynced }) => {
  const [hasAccessibility, setHasAccessibility] = useState<boolean | null>(null);
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null);
  const [projectDir, setProjectDir] = useState<string>('');
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micTestCleanupRef = useRef<(() => void) | null>(null);

  const refreshDevices = async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(list.filter((d) => d.kind === 'audioinput'));
    } catch {
      // Ignore permission error
    }
  };

  const toggleMicTest = async () => {
    if (micTesting) {
      micTestCleanupRef.current?.();
      micTestCleanupRef.current = null;
      setMicTesting(false);
      setMicLevel(0);
      return;
    }
    try {
      const constraints: MediaStreamConstraints = {
        audio: settings.audioInputDeviceId
          ? { deviceId: { exact: settings.audioInputDeviceId } }
          : true,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      void refreshDevices();
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let rafId = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        setMicLevel(Math.min(100, Math.round(rms * 350)));
        rafId = requestAnimationFrame(tick);
      };
      tick();
      setMicTesting(true);
      micTestCleanupRef.current = () => {
        cancelAnimationFrame(rafId);
        try { src.disconnect(); } catch {}
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      };
    } catch {
      setMicTesting(false);
    }
  };

  const checkPerms = async () => {
    try {
      const allowed = await window.electronAPI.checkAccessibility();
      setHasAccessibility(allowed);
    } catch {
      setHasAccessibility(false);
    }
  };

  useEffect(() => {
    checkPerms();
    void refreshDevices();
    const interval = setInterval(checkPerms, 3000);

    window.electronAPI.getUsageStats?.().then((stats) => {
      setUsageStats(stats);
    });

    window.electronAPI.getProjectDir?.().then((dir) => {
      if (dir) setProjectDir(dir);
    }).catch(() => {});

    const cleanupUsage = window.electronAPI.onUsageUpdated?.((stats) => {
      setUsageStats(stats);
    });

    return () => {
      clearInterval(interval);
      cleanupUsage?.();
      micTestCleanupRef.current?.();
    };
  }, []);

  return (
    <div className="space-y-6">
      {/* 1. Global Keyboard Shortcut */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Keyboard size={18} className="text-blue-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Global Dictation Shortcut</h3>
            <p className="text-xs text-neutral-400">Trigger speech recording from anywhere on your Mac.</p>
          </div>
        </div>

        <div className="pt-1">
          <HotkeyRecorder
            currentHotkey={settings.hotkey}
            onSave={(newHotkey, updated) => {
              if (updated && onSettingsSynced) {
                onSettingsSynced(updated);
              } else {
                onUpdate({ hotkey: newHotkey });
              }
            }}
          />
        </div>

        <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-between gap-4 text-xs">
          <div>
            <span className="font-medium text-neutral-200">Recording Mode</span>
            <p className="text-[11px] text-neutral-400">Hold the shortcut to record. Release it to transcribe and paste. A quick tap in Toggle keeps recording until the next tap.</p>
          </div>
          <div className="flex bg-neutral-800 p-0.5 rounded-lg border border-neutral-700 shrink-0" role="group" aria-label="Recording mode">
            <button
              type="button"
              aria-pressed={settings.hotkeyMode === 'toggle'}
              onClick={() => onUpdate({ hotkeyMode: 'toggle' })}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                settings.hotkeyMode === 'toggle'
                  ? 'bg-blue-600 text-white'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              Toggle (Press to start / stop)
            </button>
            <button
              type="button"
              aria-pressed={settings.hotkeyMode === 'pushToTalk'}
              onClick={() => onUpdate({ hotkeyMode: 'pushToTalk' })}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                settings.hotkeyMode === 'pushToTalk'
                  ? 'bg-blue-600 text-white'
                  : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              Push-to-Talk
            </button>
          </div>
        </div>
      </div>

      {/* 1b. Microphone Input Device & Live Test */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Mic size={18} className="text-rose-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Microphone Input</h3>
              <p className="text-xs text-neutral-400">Choose a specific microphone or use macOS System Default.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void toggleMicTest()}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              micTesting
                ? 'bg-rose-600 hover:bg-rose-500 text-white'
                : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200'
            }`}
          >
            {micTesting ? 'Stop Mic Test' : 'Test Mic Level'}
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <select
            aria-label="Microphone input device"
            value={settings.audioInputDeviceId || ''}
            onChange={(e) => onUpdate({ audioInputDeviceId: e.target.value })}
            className="flex-1 px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 text-neutral-100"
          >
            <option value="">macOS System Default</option>
            {audioDevices.map((d, idx) => (
              <option key={d.deviceId || idx} value={d.deviceId}>
                {d.label || `Microphone ${idx + 1}`}
              </option>
            ))}
          </select>
        </div>

        {micTesting && (
          <div className="space-y-1">
            <div className="w-full h-2 rounded-full bg-neutral-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 transition-all duration-75"
                style={{ width: `${Math.max(4, micLevel)}%` }}
              />
            </div>
            <p className="text-[11px] text-neutral-400">Speak into your microphone to verify input level.</p>
          </div>
        )}
      </div>

      {/* 2. Output & Pasting Behavior */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <ArrowDownToLine size={18} className="text-emerald-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Output & Insertion</h3>
            <p className="text-xs text-neutral-400">Control how dictated text is delivered to your Mac.</p>
          </div>
        </div>

        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
            <label htmlFor="toggle-auto-paste" className="cursor-pointer pr-4">
              <span className="font-medium text-xs text-neutral-200 block">Auto-paste into active app</span>
              <span className="text-[11px] text-neutral-400 block">
                Immediately pastes (Cmd+V) the transcribed text right where your cursor was typing.
              </span>
            </label>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                id="toggle-auto-paste"
                type="checkbox"
                checked={settings.autoPaste}
                onChange={(e) => onUpdate({ autoPaste: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-neutral-700 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
            </label>
          </div>

          <div className="flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
            <label htmlFor="toggle-copy-clipboard" className="cursor-pointer pr-4">
              <span className="font-medium text-xs text-neutral-200 block">Copy to clipboard</span>
              <span className="text-[11px] text-neutral-400 block">
                Keep a copy of the transcribed text on your macOS clipboard. Disable to preserve your previous clipboard contents (including images and rich text) after pasting.
              </span>
            </label>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                id="toggle-copy-clipboard"
                type="checkbox"
                checked={settings.copyToClipboard}
                onChange={(e) => onUpdate({ copyToClipboard: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-neutral-700 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
            </label>
          </div>

          <div className="flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
            <label htmlFor="toggle-sound-effects" className="cursor-pointer pr-4">
              <span className="font-medium text-xs text-neutral-200 block">Sound Effects</span>
              <span className="text-[11px] text-neutral-400 block">
                Subtle audio chimes on start recording, stop recording, and successful paste.
              </span>
            </label>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                id="toggle-sound-effects"
                type="checkbox"
                checked={settings.soundEffects}
                onChange={(e) => onUpdate({ soundEffects: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-neutral-700 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600"></div>
            </label>
          </div>
        </div>
      </div>

      {/* 3. Launch & Startup */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Rocket size={18} className="text-cyan-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Launch & Startup</h3>
            <p className="text-xs text-neutral-400">Configure how OpenHandy starts on your Mac.</p>
          </div>
        </div>

        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
            <label htmlFor="toggle-open-login" className="cursor-pointer pr-4">
              <span className="font-medium text-xs text-neutral-200 block">Open at Login</span>
              <span className="text-[11px] text-neutral-400 block">
                Automatically start OpenHandy in the background when your Mac turns on or logs in.
              </span>
            </label>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                id="toggle-open-login"
                type="checkbox"
                checked={settings.openAtLogin ?? true}
                onChange={(e) => onUpdate({ openAtLogin: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-neutral-700 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-cyan-600"></div>
            </label>
          </div>
        </div>
      </div>

      {/* Usage Meter Quick Overview */}
      {usageStats && (
        <UsageMeter stats={usageStats} compact={true} />
      )}

      {/* 4. macOS Accessibility Permissions */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Shield size={18} className="text-amber-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">macOS Accessibility Permission</h3>
              <p className="text-xs text-neutral-400">
                Required for the app to automatically paste text into other applications.
              </p>
            </div>
          </div>

          {hasAccessibility ? (
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs font-medium flex items-center gap-1">
              <Check size={13} aria-hidden="true" /> Granted
            </span>
          ) : (
            <button
              type="button"
              onClick={() => window.electronAPI.openAccessibilitySettings()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 flex items-center gap-1.5 transition-colors"
            >
              <AlertTriangle size={13} aria-hidden="true" />
              Open Settings <ExternalLink size={11} aria-hidden="true" />
            </button>
          )}
        </div>

        {!hasAccessibility && (
          <p className="text-[11px] text-amber-300/80 bg-amber-500/10 p-2.5 rounded-lg border border-amber-500/20">
            If auto-paste does not paste into other apps, click "Open Settings", unlock the lock icon, and allow OpenHandy (or your terminal) under <strong>Privacy & Security → Accessibility</strong>.
          </p>
        )}
      </div>

      {/* 5. Project Source & Editing */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Code2 size={18} className="text-purple-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Project Source & Editing</h3>
              <p className="text-xs text-neutral-400">
                You can edit the full source code anytime. Changes can be tested live or rebuilt.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.electronAPI.openProjectFolder()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors"
            >
              <FolderOpen size={13} aria-hidden="true" />
              Open Folder
            </button>
            <button
              type="button"
              onClick={() => window.electronAPI.openInEditor()}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-purple-600 hover:bg-purple-500 text-white flex items-center gap-1.5 transition-colors"
            >
              <Code2 size={13} aria-hidden="true" />
              Open in VS Code / Cursor
            </button>
          </div>
        </div>

        <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800/80 space-y-2 text-xs">
          {projectDir && (
            <div className="flex items-center justify-between gap-4 text-neutral-400">
              <span className="shrink-0">Local Directory:</span>
              <span className="font-mono text-neutral-300 truncate" title={projectDir}>{projectDir}</span>
            </div>
          )}
          <div className="flex items-center justify-between text-neutral-400">
            <span>GitHub Repository:</span>
            <a
              href="https://github.com/Yz613/open-handy"
              target="_blank"
              rel="noreferrer"
              className="text-blue-400 hover:underline flex items-center gap-1"
            >
              github.com/Yz613/open-handy <ExternalLink size={11} aria-hidden="true" />
            </a>
          </div>
          <div className="pt-1 text-[11px] text-neutral-500 border-t border-neutral-800/60">
            To edit live: run <code className="text-neutral-300 bg-neutral-800 px-1 py-0.5 rounded">npm start</code> in terminal.
            To rebuild into /Applications: run <code className="text-neutral-300 bg-neutral-800 px-1 py-0.5 rounded">npm run package:mac</code>.
          </div>
        </div>
      </div>
    </div>
  );
};
