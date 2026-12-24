import React, { useState, useEffect, useRef } from 'react';
import { Keyboard, Check, RefreshCw, AlertCircle, Edit3 } from 'lucide-react';
import { AppSettings } from '../../electron/providers/types';

interface HotkeyRecorderProps {
  currentHotkey: string;
  onSave: (hotkey: string, updatedSettings?: AppSettings) => void;
}

const STANDALONE_MODIFIER_MAP: Record<string, string> = {
  ControlLeft: 'LeftControl',
  ControlRight: 'RightControl',
  AltLeft: 'LeftOption',
  AltRight: 'RightOption',
  MetaLeft: 'LeftCommand',
  MetaRight: 'RightCommand',
  ShiftLeft: 'LeftShift',
  ShiftRight: 'RightShift',
  CapsLock: 'CapsLock',
};

export const HotkeyRecorder: React.FC<HotkeyRecorderProps> = ({ currentHotkey, onSave }) => {
  const [isRecording, setIsRecording] = useState(false);
  const [preview, setPreview] = useState(currentHotkey || 'LeftControl');
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualText, setManualText] = useState(currentHotkey || 'LeftControl');
  const [liveModifiers, setLiveModifiers] = useState<string[]>([]);
  const pendingModifierRef = useRef<string | null>(null);
  const chordUsedRef = useRef(false);

  useEffect(() => {
    setPreview(currentHotkey || 'LeftControl');
    setManualText(currentHotkey || 'LeftControl');
  }, [currentHotkey]);

  useEffect(() => {
    if (!window.electronAPI?.onNativeKeyRecorded) return;

    const unsub = window.electronAPI.onNativeKeyRecorded((data) => {
      if (isRecording) {
        pendingModifierRef.current = null;
        chordUsedRef.current = false;
        setIsRecording(false);
        setLiveModifiers([]);
        void applyHotkey(data.key);
      }
    });

    return () => unsub();
  }, [isRecording]);

  useEffect(() => {
    if (!window.electronAPI) return;
    if (isRecording) {
      pendingModifierRef.current = null;
      chordUsedRef.current = false;
      window.electronAPI.startRecordingHotkey();
    } else {
      window.electronAPI.stopRecordingHotkey();
    }
  }, [isRecording]);

  const getAcceleratorKeyName = (e: KeyboardEvent): string => {
    const code = e.code;
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    if (code === 'Space') return 'Space';
    if (code.startsWith('F') && /^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    if (code === 'Backquote') return '`';
    if (code === 'Minus') return '-';
    if (code === 'Equal') return '=';
    if (code === 'BracketLeft') return '[';
    if (code === 'BracketRight') return ']';
    if (code === 'Backslash') return '\\';
    if (code === 'Semicolon') return ';';
    if (code === 'Quote') return "'";
    if (code === 'Comma') return ',';
    if (code === 'Period') return '.';
    if (code === 'Slash') return '/';
    if (code === 'Tab') return 'Tab';
    if (code === 'Enter') return 'Return';
    if (code === 'Backspace') return 'Backspace';
    return '';
  };

  const formatDisplayHotkey = (acc: string) => {
    if (!acc) return 'Not Set';
    switch (acc) {
      case 'LeftControl': return '⌃ Left Control';
      case 'RightControl': return '⌃ Right Control';
      case 'LeftOption': return '⌥ Left Option';
      case 'RightOption': return '⌥ Right Option';
      case 'LeftCommand': return '⌘ Left Command';
      case 'RightCommand': return '⌘ Right Command';
      case 'LeftShift': return '⇧ Left Shift';
      case 'RightShift': return '⇧ Right Shift';
      case 'CapsLock': return '⇪ Caps Lock';
      case 'Fn': return '🌐 Fn / Globe';
      default:
        return acc
          .replace(/CommandOrControl|Cmd/g, '⌘')
          .replace(/Alt|Option/g, '⌥')
          .replace(/Shift/g, '⇧')
          .replace(/Control|Ctrl/g, '⌃')
          .replace(/\+/g, ' ');
    }
  };

  const applyHotkey = async (accelerator: string) => {
    setStatusMessage(null);

    if (!window.electronAPI) {
      onSave(accelerator);
      setPreview(accelerator);
      setStatusMessage({ type: 'success', text: 'Shortcut saved!' });
      return;
    }

    try {
      const result = await window.electronAPI.setHotkey(accelerator);
      if (result.success) {
        const savedKey = result.hotkey || accelerator;
        setPreview(savedKey);
        setManualText(savedKey);
        onSave(savedKey, result.settings);
        setStatusMessage({
          type: 'success',
          text: `Saved! Shortcut registered & active: ${formatDisplayHotkey(savedKey)}`,
        });
      } else {
        setStatusMessage({
          type: 'error',
          text: result.error || 'Failed to register shortcut with macOS.',
        });
      }
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: err.message || 'Error saving shortcut.' });
    }
  };

  useEffect(() => {
    if (!isRecording) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        pendingModifierRef.current = null;
        chordUsedRef.current = false;
        setIsRecording(false);
        setLiveModifiers([]);
        return;
      }

      const mods: string[] = [];
      if (e.metaKey) mods.push('CommandOrControl');
      if (e.ctrlKey) mods.push('Control');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      setLiveModifiers(mods);

      // Hold a standalone modifier until keyup so chords like Control+Space or Alt+D can be recorded!
      const standalone = STANDALONE_MODIFIER_MAP[e.code];
      if (standalone) {
        if (!pendingModifierRef.current) {
          pendingModifierRef.current = standalone;
          chordUsedRef.current = false;
        }
        return;
      }

      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }

      const keyName = getAcceleratorKeyName(e);
      if (!keyName) return;

      const isFKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(keyName);
      if (mods.length === 0 && !isFKey) {
        setStatusMessage({
          type: 'error',
          text: 'Global shortcuts must include at least one modifier (⌥ Option, ⌘ Command, ⌃ Control, or ⇧ Shift), or an F-key.',
        });
        return;
      }

      chordUsedRef.current = true;
      pendingModifierRef.current = null;
      const fullAccelerator = [...mods, keyName].join('+');
      setIsRecording(false);
      setLiveModifiers([]);
      void applyHotkey(fullAccelerator);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const standalone = STANDALONE_MODIFIER_MAP[e.code];
      if (standalone && pendingModifierRef.current === standalone) {
        pendingModifierRef.current = null;
        if (!chordUsedRef.current) {
          setIsRecording(false);
          setLiveModifiers([]);
          void applyHotkey(standalone);
          return;
        }
      }

      const mods: string[] = [];
      if (e.metaKey) mods.push('CommandOrControl');
      if (e.ctrlKey) mods.push('Control');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      setLiveModifiers(mods);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
    };
  }, [isRecording]);

  const presets = [
    { label: '⌃ Left Control', value: 'LeftControl', desc: 'Left Control key (Handy & Mac Dictation style)' },
    { label: '⌥ Space', value: 'Alt+Space', desc: 'Option + Space' },
    { label: '⌃ Space', value: 'Control+Space', desc: 'Control + Space' },
    { label: '⌥ D', value: 'Alt+D', desc: 'Option + D' },
    { label: '🌐 Fn / Globe', value: 'Fn', desc: 'Fn / Globe key' },
    { label: '⌃ Right Control', value: 'RightControl', desc: 'Right Control key' },
    { label: '⌘ ⇧ Space', value: 'CommandOrControl+Shift+Space', desc: 'Cmd + Shift + Space' },
    { label: 'F8', value: 'F8', desc: 'F8 key' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            setIsRecording(!isRecording);
            setStatusMessage(null);
          }}
          aria-pressed={isRecording}
          className={`px-4 py-2.5 rounded-xl border text-sm font-mono flex items-center gap-2.5 min-w-[160px] justify-center cursor-pointer transition-all select-none ${
            isRecording
              ? 'border-blue-500 bg-blue-500/15 text-blue-300 ring-2 ring-blue-500/30 animate-pulse'
              : 'border-neutral-700 bg-neutral-800/90 text-neutral-100 hover:border-neutral-600 hover:bg-neutral-800'
          }`}
          title="Click to record new shortcut"
        >
          <Keyboard size={16} className={isRecording ? 'text-blue-400' : 'text-neutral-400'} aria-hidden="true" />
          <span className="font-semibold tracking-wide">
            {isRecording
              ? liveModifiers.length > 0
                ? `${formatDisplayHotkey(liveModifiers.join('+'))} ...`
                : 'Tap modifier or press chord...'
              : formatDisplayHotkey(preview)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setIsRecording(!isRecording);
            setStatusMessage(null);
          }}
          className={`px-3.5 py-2 rounded-xl text-xs font-medium transition-colors ${
            isRecording
              ? 'bg-neutral-700 hover:bg-neutral-600 text-neutral-200'
              : 'bg-blue-600 hover:bg-blue-500 text-white shadow-sm'
          }`}
        >
          {isRecording ? 'Cancel (Esc)' : 'Record Shortcut'}
        </button>

        <button
          type="button"
          onClick={() => setShowManual(!showManual)}
          aria-expanded={showManual}
          className="px-3 py-2 rounded-xl text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-300 flex items-center gap-1.5 transition-colors"
        >
          <Edit3 size={13} aria-hidden="true" />
          {showManual ? 'Hide Manual' : 'Type Manually'}
        </button>

        {preview !== 'LeftControl' && !isRecording && (
          <button
            type="button"
            onClick={() => void applyHotkey('LeftControl')}
            className="text-xs text-neutral-400 hover:text-neutral-200 flex items-center gap-1 py-1 px-2 rounded hover:bg-neutral-800 transition-colors"
            title="Set to Left Control (Handy default)"
          >
            <RefreshCw size={12} aria-hidden="true" />
            Set to Left Control
          </button>
        )}
      </div>

      {showManual && (
        <div className="p-3 bg-neutral-950/70 border border-neutral-800 rounded-xl space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="e.g. LeftControl or Alt+Space"
              aria-label="Manual keyboard shortcut"
              className="flex-1 px-3 py-1.5 text-xs rounded-lg bg-neutral-800 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-100 font-mono"
            />
            <button
              type="button"
              onClick={() => void applyHotkey(manualText)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
            >
              Save Shortcut
            </button>
          </div>
          <p className="text-[11px] text-neutral-400">
            Use standard names: <code className="text-neutral-300">LeftControl</code>, <code className="text-neutral-300">RightControl</code>, <code className="text-neutral-300">Fn</code>, <code className="text-neutral-300">CapsLock</code>, <code className="text-neutral-300">Alt+Space</code>, <code className="text-neutral-300">Control+Space</code>.
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <span className="text-[11px] text-neutral-400 font-medium">Quick 1-Click Presets:</span>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => {
            const isCurrent = preview === p.value;
            return (
              <button
                key={p.value}
                type="button"
                aria-pressed={isCurrent}
                onClick={() => void applyHotkey(p.value)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
                  isCurrent
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40 ring-1 ring-blue-500/30'
                    : 'bg-neutral-800/80 hover:bg-neutral-700 text-neutral-300 border border-neutral-700/60'
                }`}
                title={p.desc}
              >
                {isCurrent && <Check size={12} className="text-blue-400" aria-hidden="true" />}
                <span>{p.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {statusMessage && (
        <div
          role={statusMessage.type === 'error' ? 'alert' : 'status'}
          className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
            statusMessage.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
              : 'bg-rose-500/10 text-rose-300 border border-rose-500/20'
          }`}
        >
          {statusMessage.type === 'success' ? (
            <Check size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle size={14} className="text-rose-400 shrink-0" aria-hidden="true" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}
    </div>
  );
};
