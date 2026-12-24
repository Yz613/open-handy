import React, { useEffect, useState } from 'react';
import {
  Users,
  Plus,
  Trash2,
  Check,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Shuffle,
  Cpu,
  AppWindow,
  Layers,
} from 'lucide-react';
import {
  AppSettings,
  ProviderAccount,
  STTProviderId,
  LLMProviderId,
  AppMatchRule,
} from '../../electron/providers/types';

interface AccountsRoutingProps {
  settings: AppSettings;
  onUpdate: (partial: Partial<AppSettings>) => void;
  onSettingsSynced?: (updated: AppSettings) => void;
}

const PROVIDER_OPTIONS: Array<{ id: STTProviderId | LLMProviderId; label: string }> = [
  { id: 'vercel', label: 'Vercel AI Gateway (MAI 2.5 / LLMs)' },
  { id: 'groq', label: 'Groq (Whisper Turbo / Llama)' },
  { id: 'openai', label: 'OpenAI (Whisper / GPT-4o)' },
  { id: 'azure', label: 'Microsoft Azure OpenAI' },
  { id: 'deepgram', label: 'Deepgram (Nova-3 / Nova-2)' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'anthropic', label: 'Anthropic Claude (LLM)' },
  { id: 'openrouter', label: 'OpenRouter (LLM)' },
  { id: 'cloudflare', label: 'Cloudflare Workers AI' },
  { id: 'custom', label: 'Custom / Local Server' },
];

export const AccountsRouting: React.FC<AccountsRoutingProps> = ({
  settings,
  onUpdate,
  onSettingsSynced,
}) => {
  const [keychainAvailable, setKeychainAvailable] = useState(false);
  const [health, setHealth] = useState<Record<string, { remainingSeconds: number; reason: string }>>({});
  const [showAddForm, setShowAddForm] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { success: boolean; message: string }>>({});

  // New account form state
  const [label, setLabel] = useState('');
  const [provider, setProvider] = useState<STTProviderId | LLMProviderId>('vercel');
  const [secret, setSecret] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [accountIdField, setAccountIdField] = useState('');
  const [sttModel, setSttModel] = useState('');
  const [llmModel, setLlmModel] = useState('');

  // New app rule form state
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRulePreset, setNewRulePreset] = useState('clean');

  useEffect(() => {
    window.electronAPI?.isKeychainAvailable?.().then(setKeychainAvailable).catch(() => {});
    window.electronAPI?.getAccountHealth?.().then(setHealth).catch(() => {});
  }, []);

  const handleSaveAccount = async () => {
    if (!label.trim()) return;
    const newAccount: ProviderAccount = {
      id: `acct_${Date.now()}`,
      label: label.trim(),
      provider,
      enabled: true,
      priority: settings.accounts.length + 1,
      endpoint: endpoint.trim() || undefined,
      accountId: accountIdField.trim() || undefined,
      sttModel: sttModel.trim() || undefined,
      llmModel: llmModel.trim() || undefined,
    };
    const updated = await window.electronAPI.upsertAccount(newAccount, secret);
    onSettingsSynced?.(updated);
    setLabel('');
    setSecret('');
    setEndpoint('');
    setAccountIdField('');
    setSttModel('');
    setLlmModel('');
    setShowAddForm(false);
  };

  const handleDeleteAccount = async (id: string) => {
    const updated = await window.electronAPI.deleteAccount(id);
    onSettingsSynced?.(updated);
  };

  const handleTestAccount = async (id: string) => {
    setTestingId(id);
    try {
      const res = await window.electronAPI.testAccount(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err: any) {
      setTestResults((prev) => ({ ...prev, [id]: { success: false, message: err.message || 'Test failed' } }));
    } finally {
      setTestingId(null);
    }
  };

  const handleApplyProfile = async (profileId: string) => {
    const updated = await window.electronAPI.applyProfile(profileId);
    onSettingsSynced?.(updated);
  };

  const toggleFailoverAccount = (id: string) => {
    const exists = settings.failoverAccountIds.includes(id);
    const next = exists
      ? settings.failoverAccountIds.filter((x) => x !== id)
      : [...settings.failoverAccountIds, id];
    onUpdate({ failoverAccountIds: next });
  };

  const toggleAppRule = (ruleId: string) => {
    const next = settings.appRules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r));
    onUpdate({ appRules: next });
  };

  const addAppRule = () => {
    if (!newRuleName.trim() || !newRulePattern.trim()) return;
    const rule: AppMatchRule = {
      id: `rule_${Date.now()}`,
      name: newRuleName.trim(),
      appPattern: newRulePattern.trim(),
      presetId: newRulePreset,
      enabled: true,
    };
    onUpdate({ appRules: [...settings.appRules, rule] });
    setNewRuleName('');
    setNewRulePattern('');
  };

  const deleteAppRule = (ruleId: string) => {
    onUpdate({ appRules: settings.appRules.filter((r) => r.id !== ruleId) });
  };

  return (
    <div className="space-y-6">
      {/* 1. Workspace Profiles */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Layers size={18} className="text-cyan-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Workspace Profiles</h3>
            <p className="text-xs text-neutral-400">One-click switching between Personal, Work, and 100% Offline privacy modes (also available in the Menu Bar tray).</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
          {settings.profiles.map((profile) => {
            const isActive = settings.activeProfileId === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => void handleApplyProfile(profile.id)}
                className={`text-left p-3 rounded-lg border transition-all ${
                  isActive
                    ? 'border-cyan-500 bg-cyan-500/10 text-neutral-100 ring-1 ring-cyan-500/30'
                    : 'border-neutral-800 bg-neutral-800/40 hover:bg-neutral-800/80 text-neutral-300'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-semibold text-xs text-neutral-100">{profile.name}</span>
                  {profile.offlineOnly && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[10px]">
                      Offline
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-neutral-400">{profile.description}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Multi-Account Keychain Vault */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Users size={18} className="text-blue-400" aria-hidden="true" />
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-sm text-neutral-100">Multi-Account Credential Vault</h3>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[10px] font-medium flex items-center gap-1">
                  <ShieldCheck size={11} aria-hidden="true" />
                  {keychainAvailable ? 'macOS Keychain Encrypted' : 'Protected Local Vault'}
                </span>
              </div>
              <p className="text-xs text-neutral-400">
                Add multiple Personal, Work, or Client accounts across providers for instant switching and automatic failover.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAddForm(!showAddForm)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white flex items-center gap-1.5 transition-colors"
          >
            <Plus size={14} aria-hidden="true" />
            Add Account
          </button>
        </div>

        {showAddForm && (
          <div className="p-4 rounded-xl bg-neutral-950/70 border border-neutral-700 space-y-3 text-xs animate-fade-in">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="acct-label" className="block text-neutral-400 mb-1">Account Label</label>
                <input
                  id="acct-label"
                  type="text"
                  placeholder="e.g. Work Vercel, Personal Groq"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
                />
              </div>

              <div>
                <label htmlFor="acct-provider" className="block text-neutral-400 mb-1">Provider</label>
                <select
                  id="acct-provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
                >
                  {PROVIDER_OPTIONS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>

              <div className="col-span-2">
                <label htmlFor="acct-secret" className="block text-neutral-400 mb-1">API Key / Token (stored encrypted in Keychain)</label>
                <input
                  id="acct-secret"
                  type="password"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="none"
                  placeholder="Paste API key or token..."
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
                />
              </div>

              <div>
                <label htmlFor="acct-stt-model" className="block text-neutral-400 mb-1">STT Model Override (Optional)</label>
                <input
                  id="acct-stt-model"
                  type="text"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="none"
                  placeholder="e.g. microsoft/mai-transcribe-2.5"
                  value={sttModel}
                  onChange={(e) => setSttModel(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
                />
              </div>

              <div>
                <label htmlFor="acct-llm-model" className="block text-neutral-400 mb-1">LLM Model Override (Optional)</label>
                <input
                  id="acct-llm-model"
                  type="text"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="none"
                  placeholder="e.g. openai/gpt-4o-mini"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
                />
              </div>

              {(provider === 'azure' || provider === 'vercel' || provider === 'openai' || provider === 'custom') && (
                <div className="col-span-2">
                  <label htmlFor="acct-endpoint" className="block text-neutral-400 mb-1">Endpoint / Base URL (Optional)</label>
                  <input
                    id="acct-endpoint"
                    type="url"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="none"
                    placeholder="https://..."
                    value={endpoint}
                    onChange={(e) => setEndpoint(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
                  />
                </div>
              )}

              {provider === 'cloudflare' && (
                <div className="col-span-2">
                  <label htmlFor="acct-cf-id" className="block text-neutral-400 mb-1">Cloudflare Account ID</label>
                  <input
                    id="acct-cf-id"
                    type="text"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="none"
                    placeholder="Account ID"
                    value={accountIdField}
                    onChange={(e) => setAccountIdField(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-3 py-1.5 rounded-lg text-neutral-400 hover:text-neutral-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveAccount()}
                disabled={!label.trim()}
                className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50"
              >
                Save to Vault
              </button>
            </div>
          </div>
        )}

        {settings.accounts.length === 0 ? (
          <div className="p-4 rounded-lg bg-neutral-950/50 border border-neutral-800/80 text-xs text-neutral-400">
            No named accounts yet. You can keep using single-key providers in <strong>API Keys & Providers</strong>, or add multiple accounts here for automatic failover across accounts.
          </div>
        ) : (
          <div className="space-y-2.5">
            {settings.accounts.map((acct) => {
              const isPrimaryStt = settings.activeSttAccountId === acct.id;
              const isPrimaryLlm = settings.activeLlmAccountId === acct.id;
              const inFailover = settings.failoverAccountIds.includes(acct.id);
              const cooldown = health[`account:${acct.id}`];
              const testRes = testResults[acct.id];

              return (
                <div key={acct.id} className="p-3.5 rounded-xl bg-neutral-950/60 border border-neutral-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-xs text-neutral-100">{acct.label}</span>
                      <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-300 uppercase font-mono text-[10px]">
                        {acct.provider}
                      </span>
                      {acct.hasSecret && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                          Key Stored
                        </span>
                      )}
                      {isPrimaryStt && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 text-[10px] font-medium">
                          Primary STT
                        </span>
                      )}
                      {isPrimaryLlm && (
                        <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px] font-medium">
                          Primary LLM
                        </span>
                      )}
                      {inFailover && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                          Failover #{settings.failoverAccountIds.indexOf(acct.id) + 1}
                        </span>
                      )}
                      {cooldown && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">
                          Cooldown {cooldown.remainingSeconds}s
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdate({ activeSttAccountId: isPrimaryStt ? '' : acct.id })}
                        className={`px-2 py-1 rounded text-[11px] transition-colors ${
                          isPrimaryStt ? 'bg-blue-600 text-white' : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300'
                        }`}
                      >
                        {isPrimaryStt ? 'Unset STT' : 'Use STT'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdate({ activeLlmAccountId: isPrimaryLlm ? '' : acct.id })}
                        className={`px-2 py-1 rounded text-[11px] transition-colors ${
                          isPrimaryLlm ? 'bg-purple-600 text-white' : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300'
                        }`}
                      >
                        {isPrimaryLlm ? 'Unset LLM' : 'Use LLM'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleFailoverAccount(acct.id)}
                        className={`px-2 py-1 rounded text-[11px] transition-colors ${
                          inFailover ? 'bg-amber-600/30 text-amber-200 border border-amber-500/40' : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300'
                        }`}
                      >
                        {inFailover ? 'In Failover' : '+ Failover'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTestAccount(acct.id)}
                        disabled={testingId === acct.id}
                        className="px-2 py-1 rounded text-[11px] bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1"
                      >
                        {testingId === acct.id && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
                        Test
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAccount(acct.id)}
                        aria-label={`Delete account ${acct.label}`}
                        className="p-1 rounded text-neutral-500 hover:text-rose-400 hover:bg-rose-500/10"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {testRes && (
                    <div
                      role={testRes.success ? 'status' : 'alert'}
                      className={`p-2 rounded text-[11px] flex items-center gap-1.5 ${
                        testRes.success ? 'bg-emerald-500/10 text-emerald-300' : 'bg-rose-500/10 text-rose-300'
                      }`}
                    >
                      {testRes.success ? <Check size={12} aria-hidden="true" /> : <AlertCircle size={12} aria-hidden="true" />}
                      <span>{testRes.message}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Speed, Compression & Smart Routing Toggles */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Cpu size={18} className="text-amber-400" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-sm text-neutral-100">Speed, Efficiency & Auto-Failover</h3>
            <p className="text-xs text-neutral-400">Optimize latency, upload bandwidth, and cross-account resilience.</p>
          </div>
        </div>

        <div className="space-y-2.5 pt-1 text-xs">
          {[
            {
              id: 'toggle-failover',
              label: 'Automatic cross-account failover',
              desc: 'If the primary account hits a 429 rate limit, timeout, or outage, immediately retry on the next healthy account.',
              checked: settings.autoFailover,
              onChange: (v: boolean) => onUpdate({ autoFailover: v }),
            },
            {
              id: 'toggle-opus',
              label: 'Opus audio compression for REST STT (8–10× smaller uploads)',
              desc: 'Compresses recorded audio to 32 kbps Opus for MAI 2.5, Groq, OpenAI, Deepgram, and Gemini REST uploads.',
              checked: settings.compressRestAudio,
              onChange: (v: boolean) => onUpdate({ compressRestAudio: v }),
            },
            {
              id: 'toggle-short-skip',
              label: 'Smart short-utterance routing (<15 words → 0ms local polish)',
              desc: 'Skips cloud LLM round-trip on short Clean & Polish replies unless complex self-corrections are detected.',
              checked: settings.smartShortUtteranceSkipLlm,
              onChange: (v: boolean) => onUpdate({ smartShortUtteranceSkipLlm: v }),
            },
            {
              id: 'toggle-live-captions',
              label: 'Live streaming captions in Floating HUD',
              desc: 'Displays partial words in real time inside the pill when using a WebSocket streaming model.',
              checked: settings.liveCaptions,
              onChange: (v: boolean) => onUpdate({ liveCaptions: v }),
            },
          ].map((item) => (
            <div key={item.id} className="flex items-center justify-between p-3 rounded-lg bg-neutral-800/40 border border-neutral-800">
              <label htmlFor={item.id} className="cursor-pointer pr-4">
                <span className="font-medium text-neutral-200 block">{item.label}</span>
                <span className="text-[11px] text-neutral-400 block">{item.desc}</span>
              </label>
              <input
                id={item.id}
                type="checkbox"
                checked={item.checked}
                onChange={(e) => item.onChange(e.target.checked)}
                className="h-4 w-4 accent-blue-600 cursor-pointer shrink-0"
              />
            </div>
          ))}
        </div>
      </div>

      {/* 4. Context-Aware App Matching Rules */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AppWindow size={18} className="text-emerald-400" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">App-Aware AI Matching Rules</h3>
              <p className="text-xs text-neutral-400">Automatically switch presets based on the focused macOS app (IDE, Mail, Slack, Notes).</p>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.appMatchingEnabled}
              onChange={(e) => onUpdate({ appMatchingEnabled: e.target.checked })}
              className="h-4 w-4 accent-emerald-600"
            />
            <span>Enabled</span>
          </label>
        </div>

        <div className="space-y-2">
          {settings.appRules.map((rule) => (
            <div key={rule.id} className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800 text-xs">
              <div className="flex items-center gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={() => toggleAppRule(rule.id)}
                  aria-label={`Enable rule ${rule.name}`}
                  className="h-4 w-4 accent-emerald-600 shrink-0"
                />
                <div className="min-w-0">
                  <div className="font-medium text-neutral-200">{rule.name}</div>
                  <div className="text-[11px] text-neutral-500 font-mono truncate">{rule.appPattern}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px]">
                  {settings.presets.find((p) => p.id === rule.presetId)?.name || rule.presetId}
                </span>
                <button
                  type="button"
                  onClick={() => deleteAppRule(rule.id)}
                  aria-label={`Delete rule ${rule.name}`}
                  className="p-1 rounded text-neutral-500 hover:text-rose-400"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 pt-2 border-t border-neutral-800 text-xs">
          <input
            type="text"
            placeholder="Rule name (e.g. Linear)"
            value={newRuleName}
            onChange={(e) => setNewRuleName(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          />
          <input
            type="text"
            spellCheck={false}
            placeholder="App / bundle pattern"
            value={newRulePattern}
            onChange={(e) => setNewRulePattern(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 font-mono"
          />
          <select
            value={newRulePreset}
            onChange={(e) => setNewRulePreset(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100"
          >
            {settings.presets.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={addAppRule}
            disabled={!newRuleName.trim() || !newRulePattern.trim()}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50 flex items-center justify-center gap-1"
          >
            <Shuffle size={12} aria-hidden="true" /> Add Rule
          </button>
        </div>
      </div>
    </div>
  );
};
