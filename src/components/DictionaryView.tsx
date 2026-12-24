import React, { useState } from 'react';
import { BookOpen, Globe, Plus, Trash2, Zap, Upload } from 'lucide-react';
import { AppSettings, VocabularyEntry, VoiceSnippet } from '../../electron/providers/types';

interface DictionaryViewProps {
  settings: AppSettings;
  onUpdate: (partial: Partial<AppSettings>) => void;
}

const LANGUAGES = [
  { code: 'auto', label: 'Auto-Detect (65 languages on MAI 2.5)' },
  { code: 'en', label: 'English (en)' },
  { code: 'es', label: 'Spanish (es)' },
  { code: 'fr', label: 'French (fr)' },
  { code: 'de', label: 'German (de)' },
  { code: 'he', label: 'Hebrew (he)' },
  { code: 'ar', label: 'Arabic (ar)' },
  { code: 'pt', label: 'Portuguese (pt)' },
  { code: 'it', label: 'Italian (it)' },
  { code: 'ja', label: 'Japanese (ja)' },
  { code: 'ko', label: 'Korean (ko)' },
  { code: 'zh', label: 'Chinese (zh)' },
  { code: 'hi', label: 'Hindi (hi)' },
  { code: 'ru', label: 'Russian (ru)' },
];

export const DictionaryView: React.FC<DictionaryViewProps> = ({ settings, onUpdate }) => {
  const [term, setTerm] = useState('');
  const [replacement, setReplacement] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [showBulk, setShowBulk] = useState(false);

  const [trigger, setTrigger] = useState('');
  const [expansion, setExpansion] = useState('');

  const addTerm = () => {
    if (!term.trim()) return;
    const next: VocabularyEntry = {
      term: term.trim(),
      replacement: replacement.trim() || undefined,
    };
    onUpdate({ vocabulary: [next, ...settings.vocabulary] });
    setTerm('');
    setReplacement('');
  };

  const importBulkTerms = () => {
    const rawItems = bulkText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (rawItems.length === 0) return;

    const existing = new Set(settings.vocabulary.map((v) => v.term.toLowerCase()));
    const added: VocabularyEntry[] = [];
    for (const item of rawItems) {
      if (!existing.has(item.toLowerCase())) {
        existing.add(item.toLowerCase());
        added.push({ term: item });
      }
    }
    if (added.length > 0) {
      onUpdate({ vocabulary: [...added, ...settings.vocabulary] });
    }
    setBulkText('');
    setShowBulk(false);
  };

  const removeTerm = (idx: number) => {
    onUpdate({ vocabulary: settings.vocabulary.filter((_, i) => i !== idx) });
  };

  const addSnippet = () => {
    if (!trigger.trim() || !expansion.trim()) return;
    const item: VoiceSnippet = {
      id: `snip_${Date.now()}`,
      trigger: trigger.trim(),
      expansion: expansion.trim(),
      enabled: true,
    };
    onUpdate({ snippets: [item, ...settings.snippets] });
    setTrigger('');
    setExpansion('');
  };

  const toggleSnippet = (id: string) => {
    onUpdate({
      snippets: settings.snippets.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)),
    });
  };

  const removeSnippet = (id: string) => {
    onUpdate({ snippets: settings.snippets.filter((s) => s.id !== id) });
  };

  return (
    <div className="space-y-6">
      {/* 1. Language & MAI 2.5 Options */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Globe size={18} className="text-sky-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Language & MAI-Transcribe-2.5 Controls</h3>
            <p className="text-xs text-neutral-400">
              Configure language pinning, native disfluency style, and multi-speaker diarization.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <label htmlFor="dict-lang" className="block text-neutral-400 mb-1">Spoken Language</label>
            <select
              id="dict-lang"
              value={settings.language || 'auto'}
              onChange={(e) => onUpdate({ language: e.target.value })}
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 text-neutral-100"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>{l.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="mai-style" className="block text-neutral-400 mb-1">MAI 2.5 Transcription Style</label>
            <select
              id="mai-style"
              value={settings.maiStyle || 'auto'}
              onChange={(e) => onUpdate({ maiStyle: e.target.value as AppSettings['maiStyle'] })}
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 text-neutral-100"
            >
              <option value="auto">Auto (Match Active Preset)</option>
              <option value="clean">Clean (Native disfluency cleanup)</option>
              <option value="verbatim">Verbatim (Keep exact fillers & pauses)</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
            <label htmlFor="toggle-diarization" className="cursor-pointer pr-4">
              <span className="font-medium text-neutral-200 block">Speaker Diarization (Meetings & Multi-Speaker)</span>
              <span className="text-[11px] text-neutral-400 block">
                Enables MAI 2.5 and Deepgram speaker attribution for multi-speaker recordings.
              </span>
            </label>
            <input
              id="toggle-diarization"
              type="checkbox"
              checked={Boolean(settings.maiDiarization)}
              onChange={(e) => onUpdate({ maiDiarization: e.target.checked })}
              className="h-4 w-4 accent-sky-600 cursor-pointer shrink-0"
            />
          </div>
        </div>
      </div>

      {/* 2. Personal Dictionary & Keyword Biasing */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BookOpen size={18} className="text-emerald-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">
                Personal Dictionary & Keyword Biasing ({settings.vocabulary.length.toLocaleString()} / 10,000)
              </h3>
              <p className="text-xs text-neutral-400">
                Sent as bias keywords to MAI 2.5, Whisper prompt, Deepgram, and Gemini — plus optional post-STT auto-replacement.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowBulk(!showBulk)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5"
          >
            <Upload size={13} aria-hidden="true" />
            Bulk Import
          </button>
        </div>

        {showBulk && (
          <div className="p-3 rounded-lg bg-neutral-950/70 border border-neutral-700 space-y-2 text-xs">
            <textarea
              rows={4}
              placeholder="Paste comma or newline-separated terms (e.g. OpenHandy, Supabase, kubectl, Yehuda)..."
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowBulk(false)} className="px-2.5 py-1 text-neutral-400">Cancel</button>
              <button
                type="button"
                onClick={importBulkTerms}
                className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium"
              >
                Import Terms
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
          <input
            type="text"
            placeholder="Heard term / keyword (e.g. Versacell)"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="md:col-span-2 px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          />
          <input
            type="text"
            placeholder="Replace with (optional, e.g. Vercel)"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            className="md:col-span-2 px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          />
          <button
            type="button"
            onClick={addTerm}
            disabled={!term.trim()}
            className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50 flex items-center justify-center gap-1"
          >
            <Plus size={14} aria-hidden="true" /> Add
          </button>
        </div>

        {settings.vocabulary.length > 0 && (
          <div className="flex flex-wrap gap-2 max-h-44 overflow-y-auto pt-1">
            {settings.vocabulary.map((v, idx) => (
              <span
                key={`${v.term}-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-800 border border-neutral-700 text-xs text-neutral-200"
              >
                <span>{v.term}</span>
                {v.replacement && (
                  <span className="text-emerald-400 font-mono text-[11px]">→ {v.replacement}</span>
                )}
                <button
                  type="button"
                  onClick={() => removeTerm(idx)}
                  aria-label={`Remove ${v.term}`}
                  className="text-neutral-500 hover:text-rose-400"
                >
                  <Trash2 size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 3. Spoken Snippets & Macros */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Zap size={18} className="text-purple-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Spoken Snippets & Macros</h3>
            <p className="text-xs text-neutral-400">
              Automatically expand spoken trigger phrases into links, addresses, signatures, or boilerplate.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
          <input
            type="text"
            placeholder="Trigger phrase (e.g. my calendar link)"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            className="md:col-span-2 px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          />
          <input
            type="text"
            placeholder="Expanded text (e.g. https://cal.com/me)"
            value={expansion}
            onChange={(e) => setExpansion(e.target.value)}
            className="md:col-span-2 px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          />
          <button
            type="button"
            onClick={addSnippet}
            disabled={!trigger.trim() || !expansion.trim()}
            className="px-3 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-medium disabled:opacity-50 flex items-center justify-center gap-1"
          >
            <Plus size={14} aria-hidden="true" /> Add
          </button>
        </div>

        {settings.snippets.length > 0 && (
          <div className="space-y-2">
            {settings.snippets.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800 text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={() => toggleSnippet(s.id)}
                    aria-label={`Enable snippet ${s.trigger}`}
                    className="h-4 w-4 accent-purple-600 shrink-0"
                  />
                  <span className="font-medium text-neutral-200 shrink-0">"{s.trigger}"</span>
                  <span className="text-neutral-500">→</span>
                  <span className="font-mono text-purple-300 truncate">{s.expansion}</span>
                </div>
                <button
                  type="button"
                  onClick={() => removeSnippet(s.id)}
                  aria-label={`Delete snippet ${s.trigger}`}
                  className="p-1 rounded text-neutral-500 hover:text-rose-400 shrink-0"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
