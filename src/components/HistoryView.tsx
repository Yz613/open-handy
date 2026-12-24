import React, { useEffect, useState } from 'react';
import {
  Search,
  Copy,
  Check,
  Trash2,
  Clock,
  FileText,
  ArrowRight,
  RotateCcw,
  AlertTriangle,
  Sparkles,
  Loader2,
} from 'lucide-react';
import {
  AppSettings,
  DictationRecord,
  UsageStats,
  FailedAudioRecord,
} from '../../electron/providers/types';
import { UsageMeter } from './UsageMeter';

interface HistoryViewProps {
  settings?: AppSettings;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ settings }) => {
  const [history, setHistory] = useState<DictationRecord[]>([]);
  const [failedAudios, setFailedAudios] = useState<FailedAudioRecord[]>([]);
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [reprocessingId, setReprocessingId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = async () => {
    try {
      const [records, stats, failed] = await Promise.all([
        window.electronAPI.getHistory(),
        window.electronAPI.getUsageStats(),
        window.electronAPI.getFailedAudios?.() || Promise.resolve([]),
      ]);
      setHistory(records);
      setUsageStats(stats);
      setFailedAudios(failed);
    } catch (e) {
      console.error('Failed to load history or usage:', e);
    }
  };

  useEffect(() => {
    void loadData();

    const cleanupUsage = window.electronAPI.onUsageUpdated?.((stats) => {
      setUsageStats(stats);
    });

    const cleanupHist = window.electronAPI.onHistoryUpdated?.((record) => {
      setHistory((prev) => [record, ...prev.filter((item) => item.id !== record.id)].slice(0, 200));
    });

    const cleanupFailed = window.electronAPI.onFailedAudioUpdated?.((items) => {
      setFailedAudios(items);
    });

    return () => {
      cleanupUsage?.();
      cleanupHist?.();
      cleanupFailed?.();
    };
  }, []);

  const handleResetUsage = async () => {
    try {
      const updated = await window.electronAPI.resetUsageStats();
      setUsageStats(updated);
    } catch (e) {
      console.error('Failed to reset usage:', e);
    }
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      if (window.electronAPI?.copyText) {
        await window.electronAPI.copyText(text);
      } else {
        await navigator.clipboard.writeText(text);
      }
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch (e) {
      console.error('Failed to copy text:', e);
    }
  };

  const handleDelete = async (id: string) => {
    await window.electronAPI.deleteHistoryRecord(id);
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearAll = async () => {
    if (window.confirm('Are you sure you want to clear all dictation history?')) {
      await window.electronAPI.clearHistory();
      setHistory([]);
    }
  };

  const handleRetryFailed = async (id: string) => {
    setRetryingId(id);
    setActionMessage(null);
    try {
      const res = await window.electronAPI.retryFailedAudio(id);
      if (res.success) {
        setActionMessage({ type: 'success', text: 'Recovered and copied transcription to clipboard!' });
      } else {
        setActionMessage({ type: 'error', text: res.error || 'Retry failed.' });
      }
    } catch (e: any) {
      setActionMessage({ type: 'error', text: e.message || 'Retry failed.' });
    } finally {
      setRetryingId(null);
    }
  };

  const handleDismissFailed = async (id: string) => {
    await window.electronAPI.dismissFailedAudio(id);
  };

  const handleReprocess = async (recordId: string, presetId: string) => {
    if (!presetId) return;
    setReprocessingId(recordId);
    setActionMessage(null);
    try {
      const res = await window.electronAPI.reprocessDictation(recordId, presetId);
      if (res.success && res.text) {
        setActionMessage({ type: 'success', text: 'Re-polished and copied to clipboard!' });
        setHistory((prev) =>
          prev.map((item) =>
            item.id === recordId
              ? {
                  ...item,
                  finalOutput: res.text!,
                  presetId,
                  presetName: settings?.presets.find((p) => p.id === presetId)?.name || presetId,
                }
              : item
          )
        );
      } else {
        setActionMessage({ type: 'error', text: res.error || 'Re-polish failed.' });
      }
    } catch (e: any) {
      setActionMessage({ type: 'error', text: e.message || 'Re-polish failed.' });
    } finally {
      setReprocessingId(null);
    }
  };

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredHistory = normalizedSearch
    ? history.filter((item) => {
        return (
          item.finalOutput.toLowerCase().includes(normalizedSearch) ||
          item.rawTranscript.toLowerCase().includes(normalizedSearch) ||
          item.sttProvider.toLowerCase().includes(normalizedSearch) ||
          (item.sttModel || '').toLowerCase().includes(normalizedSearch) ||
          (item.targetApp || '').toLowerCase().includes(normalizedSearch) ||
          item.presetName.toLowerCase().includes(normalizedSearch)
        );
      })
    : history;

  const formatDate = (timestamp: number) => {
    const d = new Date(timestamp);
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-6">
      {usageStats && (
        <UsageMeter stats={usageStats} onReset={handleResetUsage} />
      )}

      {actionMessage && (
        <div
          role={actionMessage.type === 'error' ? 'alert' : 'status'}
          className={`p-3 rounded-lg text-xs flex items-center justify-between ${
            actionMessage.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
              : 'bg-rose-500/10 text-rose-300 border border-rose-500/20'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button type="button" onClick={() => setActionMessage(null)} className="text-[11px] opacity-70 hover:opacity-100">
            Dismiss
          </button>
        </div>
      )}

      {/* Failed-Audio Recovery Queue */}
      {failedAudios.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-amber-300">
            <AlertTriangle size={16} aria-hidden="true" />
            <h3 className="font-semibold text-xs">
              Recoverable Failed Recordings ({failedAudios.length})
            </h3>
          </div>
          <div className="space-y-2">
            {failedAudios.map((item) => (
              <div
                key={item.id}
                className="p-2.5 rounded-lg bg-neutral-950/70 border border-amber-500/20 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="text-neutral-200 font-medium">
                    {formatDate(item.timestamp)} • {item.durationSeconds}s audio ({item.provider})
                  </div>
                  <div className="text-[11px] text-rose-300 truncate">{item.error}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={retryingId === item.id}
                    onClick={() => void handleRetryFailed(item.id)}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium flex items-center gap-1 disabled:opacity-50"
                  >
                    {retryingId === item.id ? (
                      <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw size={11} aria-hidden="true" />
                    )}
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDismissFailed(item.id)}
                    className="p-1 rounded text-neutral-500 hover:text-rose-400"
                    aria-label="Discard failed recording"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-4">
        <search className="relative flex-1">
          <Search size={15} className="absolute left-3 top-2.5 text-neutral-400" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search past dictations"
            placeholder="Search past dictations..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-4 py-2 rounded-lg bg-neutral-900 border border-neutral-800 text-xs text-neutral-200 focus:border-blue-500 focus:outline-none"
          />
        </search>

        {history.length > 0 && (
          <button
            type="button"
            onClick={handleClearAll}
            className="px-3 py-2 rounded-lg text-xs font-medium text-neutral-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors flex items-center gap-1.5"
          >
            <Trash2 size={13} aria-hidden="true" />
            Clear All
          </button>
        )}
      </div>

      {filteredHistory.length === 0 ? (
        <div className="py-16 text-center text-neutral-500 space-y-2">
          <FileText size={32} className="mx-auto opacity-40" aria-hidden="true" />
          <p className="text-sm font-medium">
            {normalizedSearch ? 'No matching dictations found' : 'No dictations recorded yet'}
          </p>
          <p className="text-xs">
            {normalizedSearch
              ? 'Try a different search query or clear the search box.'
              : 'Press your global shortcut anywhere on your Mac to start dictating.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredHistory.map((item) => (
            <div
              key={item.id}
              className="p-4 rounded-xl bg-neutral-900/80 border border-neutral-800/80 hover:border-neutral-700 transition-all space-y-3"
            >
              <div className="flex items-center justify-between flex-wrap gap-2 text-[11px] text-neutral-400 border-b border-neutral-800 pb-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Clock size={12} aria-hidden="true" />
                  <span>{formatDate(item.timestamp)}</span>
                  <span>•</span>
                  <span>{item.durationSeconds}s audio</span>
                  <span>•</span>
                  <span>{item.wordCount} words</span>
                  {item.timings?.totalMs !== undefined && (
                    <>
                      <span>•</span>
                      <span className="font-mono text-cyan-400" title={`STT: ${item.timings.sttMs}ms | Polish: ${item.timings.llmMs}ms | Paste: ${item.timings.pasteMs}ms`}>
                        {item.timings.totalMs}ms
                      </span>
                    </>
                  )}
                  {item.targetApp && (
                    <>
                      <span>•</span>
                      <span className="text-neutral-300">{item.targetApp}</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 uppercase font-mono text-[10px]" title={item.sttModel}>
                    {item.accountLabel || item.sttProvider}
                  </span>
                  {item.presetId !== 'raw' && (
                    <>
                      <ArrowRight size={10} className="text-neutral-500" aria-hidden="true" />
                      <span className="px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px] font-medium">
                        {item.llmProvider === 'none' ? `${item.presetName} (Local)` : item.presetName}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="text-xs text-neutral-200 leading-relaxed whitespace-pre-wrap select-text">
                {item.finalOutput}
              </div>

              {item.rawTranscript !== item.finalOutput && (
                <details className="text-[11px] text-neutral-500 pt-1">
                  <summary className="cursor-pointer hover:text-neutral-400 transition-colors">
                    View raw transcription before polish
                  </summary>
                  <p className="mt-1.5 p-2.5 rounded bg-neutral-950/70 border border-neutral-800/80 font-mono text-[10px] text-neutral-400 select-text">
                    {item.rawTranscript}
                  </p>
                </details>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                {settings?.presets && settings.presets.length > 0 ? (
                  <div className="flex items-center gap-1.5">
                    <Sparkles size={12} className="text-purple-400" aria-hidden="true" />
                    <select
                      aria-label="Re-polish with preset"
                      defaultValue=""
                      disabled={reprocessingId === item.id}
                      onChange={(e) => {
                        const val = e.target.value;
                        e.target.value = '';
                        if (val) void handleReprocess(item.id, val);
                      }}
                      className="px-2 py-1 rounded-lg text-[11px] bg-neutral-800 border border-neutral-700 text-neutral-300"
                    >
                      <option value="">{reprocessingId === item.id ? 'Re-polishing...' : 'Re-polish as...'}</option>
                      {settings.presets.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                ) : <div />}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.finalOutput, item.id)}
                    className="px-2.5 py-1 rounded-lg text-xs bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors"
                  >
                    {copiedId === item.id ? <Check size={12} className="text-emerald-400" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    <span>{copiedId === item.id ? 'Copied!' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item.id)}
                    className="p-1 rounded-lg text-neutral-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                    aria-label="Delete dictation entry"
                    title="Delete Entry"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
