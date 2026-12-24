import React, { useEffect, useState } from 'react';
import {
  Sliders,
  KeyRound,
  Layers,
  Sparkles,
  History,
  Mic,
  Check,
  Gauge,
  Users,
  BookOpen,
} from 'lucide-react';
import { AppSettings, UsageStats } from '../../electron/providers/types';
import { GeneralSettings } from './GeneralSettings';
import { ProviderConfig } from './ProviderConfig';
import { PipelineConfig } from './PipelineConfig';
import { PromptsManager } from './PromptsManager';
import { HistoryView } from './HistoryView';
import { AccountsRouting } from './AccountsRouting';
import { DictionaryView } from './DictionaryView';

type SettingsTab = 'general' | 'providers' | 'accounts' | 'pipeline' | 'dictionary' | 'prompts' | 'history';

export const Settings: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null);
  const [hasEnvGatewayKey, setHasEnvGatewayKey] = useState(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [savedBadge, setSavedBadge] = useState(false);

  useEffect(() => {
    if (!window.electronAPI) return;

    window.electronAPI.getSettings().then((s) => {
      setSettings(s);
    });

    window.electronAPI.getUsageStats?.().then((stats) => {
      setUsageStats(stats);
    });

    window.electronAPI.hasEnvGatewayKey?.().then((present) => {
      setHasEnvGatewayKey(Boolean(present));
    }).catch(() => {});

    const cleanupTab = window.electronAPI.onSwitchTab?.((tab: any) => {
      if (tab) setActiveTab(tab);
    });

    const cleanupSettings = window.electronAPI.onSettingsChanged?.((s: AppSettings) => {
      setSettings(s);
    });

    const cleanupUsage = window.electronAPI.onUsageUpdated?.((stats: UsageStats) => {
      setUsageStats(stats);
    });

    return () => {
      cleanupTab?.();
      cleanupSettings?.();
      cleanupUsage?.();
    };
  }, []);

  const flashSaved = () => {
    setSavedBadge(true);
    setTimeout(() => setSavedBadge(false), 1200);
  };

  const handleUpdate = async (partial: Partial<AppSettings>) => {
    if (!settings || !window.electronAPI) return;
    const updated = await window.electronAPI.updateSettings(partial);
    setSettings(updated);
    flashSaved();
  };

  if (!settings) {
    return (
      <div className="flex items-center justify-center h-screen bg-neutral-950 text-neutral-400">
        Loading OpenHandy...
      </div>
    );
  }

  const navItems = [
    { id: 'general', label: 'General & Hotkeys', icon: Sliders },
    { id: 'providers', label: 'API Keys & Providers', icon: KeyRound },
    { id: 'accounts', label: 'Accounts & Routing', icon: Users },
    { id: 'pipeline', label: 'Pipeline & Models', icon: Layers },
    { id: 'dictionary', label: 'Dictionary & Macros', icon: BookOpen },
    { id: 'prompts', label: 'Prompt Presets', icon: Sparkles },
    { id: 'history', label: 'Dictation History', icon: History },
  ] as const;

  return (
    <div className="flex h-screen bg-neutral-950 text-neutral-100 select-none overflow-hidden">
      {/* Sidebar */}
      <aside className="w-56 bg-neutral-900/70 border-r border-neutral-800/80 flex flex-col justify-between p-3 shrink-0">
        <div className="space-y-4">
          <div className="flex items-center gap-2.5 px-3 pt-2">
            <div className="h-8 w-8 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 text-white flex items-center justify-center shadow-lg shadow-blue-500/20">
              <Mic size={18} strokeWidth={2.5} aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-bold text-sm tracking-tight text-white">OpenHandy</h1>
              <span className="text-[10px] text-neutral-400">Speech-to-Text & AI</span>
            </div>
          </div>

          <nav aria-label="Settings sections" className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/60'
                  }`}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2">
          {usageStats && (
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className="w-full text-left p-2.5 rounded-xl bg-neutral-950/60 border border-neutral-800/80 hover:border-neutral-700 hover:bg-neutral-800/40 transition-all group cursor-pointer"
              title="Click to view full transcription usage and history"
            >
              <div className="flex items-center justify-between text-[11px] mb-1.5">
                <span className="text-neutral-400 group-hover:text-neutral-200 font-medium flex items-center gap-1.5 transition-colors">
                  <Gauge size={13} className="text-cyan-400" aria-hidden="true" /> Usage
                </span>
                <span className="font-mono text-cyan-300 font-bold text-[11px]">
                  {usageStats.totalMinutes >= 1
                    ? `${usageStats.totalMinutes}m`
                    : `${usageStats.totalSeconds}s`}
                </span>
              </div>
              <div className="w-full bg-neutral-800 h-1.5 rounded-full overflow-hidden">
                <div
                  className="bg-gradient-to-r from-cyan-500 to-blue-500 h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(100, Math.max(8, (usageStats.totalSeconds / 600) * 100))}%`
                  }}
                />
              </div>
              <div className="mt-1.5 flex justify-between text-[10px] text-neutral-500">
                <span>{usageStats.totalDictations} dictations</span>
                <span>{usageStats.totalWords.toLocaleString()} words</span>
              </div>
            </button>
          )}

          <div className="px-2 py-1.5 border-t border-neutral-800/80 flex items-center justify-between text-[11px] text-neutral-500">
            <span>v1.0.0</span>
            {savedBadge && (
              <span role="status" className="flex items-center gap-1 text-emerald-400 font-medium animate-fade-in">
                <Check size={12} aria-hidden="true" /> Saved
              </span>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-8 max-w-3xl">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold tracking-tight text-white">
              {navItems.find((n) => n.id === activeTab)?.label}
            </h2>
            <p className="text-xs text-neutral-400 mt-0.5">
              {activeTab === 'general' && 'Manage keyboard shortcuts, microphone, paste behavior, and permissions.'}
              {activeTab === 'providers' && 'Configure API keys and connection parameters for each model provider.'}
              {activeTab === 'accounts' && 'Manage multi-account Keychain vault, workspace profiles, failover, and app-aware matching.'}
              {activeTab === 'pipeline' && 'Select your active Speech-to-Text model and AI post-processing pipeline.'}
              {activeTab === 'dictionary' && 'Configure language, MAI 2.5 keyword biasing, personal dictionary, and spoken macros.'}
              {activeTab === 'prompts' && 'Customize prompts to polish, summarize, or reformat your speech.'}
              {activeTab === 'history' && 'Search, re-polish, recover failed clips, and copy previous dictations.'}
            </p>
          </div>

          {savedBadge && (
            <span role="status" className="px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs font-medium flex items-center gap-1">
              <Check size={12} aria-hidden="true" /> Settings Updated
            </span>
          )}
        </div>

        {activeTab === 'general' && (
          <GeneralSettings
            settings={settings}
            onUpdate={handleUpdate}
            onSettingsSynced={(updated) => {
              setSettings(updated);
              flashSaved();
            }}
          />
        )}
        {activeTab === 'providers' && (
          <ProviderConfig
            settings={settings}
            hasEnvGatewayKey={hasEnvGatewayKey}
            onUpdate={handleUpdate}
          />
        )}
        {activeTab === 'accounts' && (
          <AccountsRouting
            settings={settings}
            onUpdate={handleUpdate}
            onSettingsSynced={(updated) => {
              setSettings(updated);
              flashSaved();
            }}
          />
        )}
        {activeTab === 'pipeline' && (
          <PipelineConfig
            settings={settings}
            hasEnvGatewayKey={hasEnvGatewayKey}
            onUpdate={handleUpdate}
          />
        )}
        {activeTab === 'dictionary' && (
          <DictionaryView settings={settings} onUpdate={handleUpdate} />
        )}
        {activeTab === 'prompts' && (
          <PromptsManager settings={settings} onUpdate={handleUpdate} />
        )}
        {activeTab === 'history' && <HistoryView settings={settings} />}
      </main>
    </div>
  );
};
