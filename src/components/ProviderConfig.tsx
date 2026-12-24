import React, { useState } from 'react';
import { Check, AlertCircle, Loader2, Eye, EyeOff, ExternalLink, Zap } from 'lucide-react';
import { AppSettings } from '../../electron/providers/types';

interface ProviderConfigProps {
  settings: AppSettings;
  hasEnvGatewayKey?: boolean;
  onUpdate: (partial: Partial<AppSettings>) => void;
}

export const ProviderConfig: React.FC<ProviderConfigProps> = ({
  settings,
  hasEnvGatewayKey = false,
  onUpdate,
}) => {
  const [testingProviders, setTestingProviders] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { success: boolean; message: string }>>({});
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});

  const toggleVisibility = (key: string) => {
    setVisibleKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const runTest = async (providerId: string) => {
    setTestingProviders((prev) => ({ ...prev, [providerId]: true }));
    try {
      const result = await window.electronAPI.testProvider(providerId);
      setTestResults((prev) => ({ ...prev, [providerId]: result }));
    } catch (e: any) {
      setTestResults((prev) => ({
        ...prev,
        [providerId]: { success: false, message: e.message || 'Test failed' },
      }));
    } finally {
      setTestingProviders((prev) => ({ ...prev, [providerId]: false }));
    }
  };

  const renderTestBanner = (providerId: string) => {
    const res = testResults[providerId];
    if (!res) return null;
    return (
      <div
        role={res.success ? 'status' : 'alert'}
        className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
          res.success
            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
            : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
        }`}
      >
        {res.success ? <Check size={14} aria-hidden="true" /> : <AlertCircle size={14} aria-hidden="true" />}
        <span>{res.message}</span>
      </div>
    );
  };

  const renderEyeButton = (keyId: string, label: string) => (
    <button
      type="button"
      onClick={() => toggleVisibility(keyId)}
      aria-pressed={Boolean(visibleKeys[keyId])}
      aria-label={visibleKeys[keyId] ? `Hide ${label}` : `Show ${label}`}
      className="absolute right-2.5 top-2.5 text-neutral-400 hover:text-neutral-200"
    >
      {visibleKeys[keyId] ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
    </button>
  );

  const vercelCanTest = Boolean(settings.vercel.apiKey.trim() || hasEnvGatewayKey);

  return (
    <div className="space-y-6">
      <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-4 flex items-start gap-3 text-blue-200 text-xs">
        <Zap size={18} className="text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <span className="font-semibold text-blue-300">Plug & Play Any Model:</span> Configure your API keys below.
          Once added, select your preferred Speech-to-Text and LLM Post-Processing providers in the <strong>Pipeline & Models</strong> tab.
        </div>
      </div>

      {/* 1. Microsoft Azure OpenAI */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center font-bold text-xs">
              AZ
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Microsoft Azure OpenAI</h3>
              <p className="text-xs text-neutral-400">Enterprise Whisper STT and GPT-4o deployments</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('azure')}
            disabled={Boolean(testingProviders.azure) || !settings.azure.apiKey.trim() || !settings.azure.endpoint.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.azure ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('azure')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="col-span-2">
            <label htmlFor="azure-endpoint" className="block text-neutral-400 mb-1">Azure Endpoint URL</label>
            <input
              id="azure-endpoint"
              type="url"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="https://my-resource.openai.azure.com"
              value={settings.azure.endpoint}
              onChange={(e) =>
                onUpdate({ azure: { ...settings.azure, endpoint: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            />
          </div>

          <div className="col-span-2">
            <label htmlFor="azure-key" className="block text-neutral-400 mb-1">API Key</label>
            <div className="relative">
              <input
                id="azure-key"
                type={visibleKeys.azure ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="Azure API Key"
                value={settings.azure.apiKey}
                onChange={(e) =>
                  onUpdate({ azure: { ...settings.azure, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('azure', 'Azure API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="azure-stt" className="block text-neutral-400 mb-1">STT Deployment Name</label>
            <input
              id="azure-stt"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="whisper"
              value={settings.azure.deployment}
              onChange={(e) =>
                onUpdate({ azure: { ...settings.azure, deployment: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            />
          </div>

          <div>
            <label htmlFor="azure-llm" className="block text-neutral-400 mb-1">LLM Deployment Name</label>
            <input
              id="azure-llm"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="gpt-4o"
              value={settings.azure.llmDeployment}
              onChange={(e) =>
                onUpdate({ azure: { ...settings.azure, llmDeployment: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            />
          </div>

          <div className="col-span-2">
            <label htmlFor="azure-version" className="block text-neutral-400 mb-1">API Version</label>
            <input
              id="azure-version"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="2024-06-01"
              value={settings.azure.apiVersion}
              onChange={(e) =>
                onUpdate({ azure: { ...settings.azure, apiVersion: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 2. Vercel AI Gateway */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-white/10 text-white flex items-center justify-center font-bold text-xs">
              ▲
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-sm text-neutral-100">Vercel AI Gateway</h3>
                {!settings.vercel.apiKey.trim() && hasEnvGatewayKey && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 text-[10px] font-medium">
                    Active via .env
                  </span>
                )}
              </div>
              <p className="text-xs text-neutral-400">Microsoft MAI Transcribe 2.5, streaming STT, and universal LLM routing</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('vercel')}
            disabled={Boolean(testingProviders.vercel) || !vercelCanTest}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.vercel ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('vercel')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="col-span-2">
            <label htmlFor="vercel-base" className="block text-neutral-400 mb-1">Gateway Base URL</label>
            <input
              id="vercel-base"
              type="url"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="https://ai-gateway.vercel.sh/v1"
              value={settings.vercel.baseUrl}
              onChange={(e) =>
                onUpdate({ vercel: { ...settings.vercel, baseUrl: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            />
          </div>

          <div className="col-span-2">
            <label htmlFor="vercel-key" className="block text-neutral-400 mb-1">
              Gateway API Key {!settings.vercel.apiKey.trim() && hasEnvGatewayKey ? '(Optional — overriding .env AI_GATEWAY_API_KEY)' : ''}
            </label>
            <div className="relative">
              <input
                id="vercel-key"
                type={visibleKeys.vercel ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder={hasEnvGatewayKey ? 'Using AI_GATEWAY_API_KEY from .env' : 'Bearer token or API Key'}
                value={settings.vercel.apiKey}
                onChange={(e) =>
                  onUpdate({ vercel: { ...settings.vercel, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('vercel', 'Vercel Gateway API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="vercel-stt" className="block text-neutral-400 mb-1">STT Model</label>
            <input
              id="vercel-stt"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="microsoft/mai-transcribe-2.5"
              value={settings.vercel.sttModel}
              onChange={(e) =>
                onUpdate({ vercel: { ...settings.vercel, sttModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {[
                { label: 'MAI 2.5 (Fast Batch)', value: 'microsoft/mai-transcribe-2.5' },
                { label: 'MAI 2 Streaming (WS)', value: 'microsoft/mai-transcribe-2-streaming' },
              ].map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onUpdate({ vercel: { ...settings.vercel, sttModel: opt.value } })}
                  className={`px-2 py-0.5 rounded text-[10px] transition-colors ${
                    settings.vercel.sttModel === opt.value
                      ? 'bg-blue-600/25 text-blue-300 border border-blue-500/40'
                      : 'bg-neutral-800 text-neutral-400 hover:text-neutral-200 border border-neutral-700/60'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="vercel-llm" className="block text-neutral-400 mb-1">LLM Model</label>
            <input
              id="vercel-llm"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="openai/gpt-4o"
              value={settings.vercel.llmModel}
              onChange={(e) =>
                onUpdate({ vercel: { ...settings.vercel, llmModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 3. Groq (Fastest Whisper) */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-orange-600/20 text-orange-400 flex items-center justify-center font-bold text-xs">
              GQ
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-sm text-neutral-100">Groq</h3>
                <span className="px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-400 text-[10px] font-medium">
                  Fastest STT (200ms)
                </span>
              </div>
              <p className="text-xs text-neutral-400">Whisper Large v3/Turbo and Llama 3.3 / 3.1</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('groq')}
            disabled={Boolean(testingProviders.groq) || !settings.groq.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.groq ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('groq')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="col-span-2">
            <div className="flex justify-between items-center mb-1">
              <label htmlFor="groq-key" className="text-neutral-400">Groq API Key</label>
              <a
                href="https://console.groq.com/keys"
                target="_blank"
                rel="noreferrer"
                className="text-orange-400 hover:underline flex items-center gap-1 text-[11px]"
              >
                Get API Key <ExternalLink size={10} aria-hidden="true" />
              </a>
            </div>
            <div className="relative">
              <input
                id="groq-key"
                type={visibleKeys.groq ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="gsk_..."
                value={settings.groq.apiKey}
                onChange={(e) =>
                  onUpdate({ groq: { ...settings.groq, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('groq', 'Groq API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="groq-stt" className="block text-neutral-400 mb-1">STT Model</label>
            <select
              id="groq-stt"
              value={settings.groq.sttModel}
              onChange={(e) =>
                onUpdate({ groq: { ...settings.groq, sttModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            >
              <option value="whisper-large-v3-turbo">whisper-large-v3-turbo (Ultra fast)</option>
              <option value="whisper-large-v3">whisper-large-v3 (Maximum accuracy)</option>
            </select>
          </div>

          <div>
            <label htmlFor="groq-llm" className="block text-neutral-400 mb-1">LLM Polish Model</label>
            <input
              id="groq-llm"
              list="groq-llm-models"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="llama-3.3-70b-versatile"
              value={settings.groq.llmModel}
              onChange={(e) =>
                onUpdate({ groq: { ...settings.groq, llmModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <datalist id="groq-llm-models">
              <option value="llama-3.3-70b-versatile" />
              <option value="llama-3.1-8b-instant" />
              <option value="openai/gpt-oss-20b" />
            </datalist>
          </div>
        </div>
      </div>

      {/* 4. OpenAI */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-emerald-600/20 text-emerald-400 flex items-center justify-center font-bold text-xs">
              OA
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">OpenAI</h3>
              <p className="text-xs text-neutral-400">Whisper, GPT-4o Transcribe, and GPT-4o models</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('openai')}
            disabled={Boolean(testingProviders.openai) || !settings.openai.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.openai ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('openai')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="col-span-2">
            <div className="flex justify-between items-center mb-1">
              <label htmlFor="openai-key" className="text-neutral-400">OpenAI API Key</label>
              <a
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noreferrer"
                className="text-emerald-400 hover:underline flex items-center gap-1 text-[11px]"
              >
                Get API Key <ExternalLink size={10} aria-hidden="true" />
              </a>
            </div>
            <div className="relative">
              <input
                id="openai-key"
                type={visibleKeys.openai ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="sk-..."
                value={settings.openai.apiKey}
                onChange={(e) =>
                  onUpdate({ openai: { ...settings.openai, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('openai', 'OpenAI API Key')}
            </div>
          </div>

          <div className="col-span-2">
            <label htmlFor="openai-base" className="block text-neutral-400 mb-1">Custom Base URL (Optional)</label>
            <input
              id="openai-base"
              type="url"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="https://api.openai.com/v1"
              value={settings.openai.baseUrl || ''}
              onChange={(e) =>
                onUpdate({ openai: { ...settings.openai, baseUrl: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            />
          </div>

          <div>
            <label htmlFor="openai-stt" className="block text-neutral-400 mb-1">STT Model</label>
            <input
              id="openai-stt"
              list="openai-stt-models"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="whisper-1"
              value={settings.openai.sttModel}
              onChange={(e) =>
                onUpdate({ openai: { ...settings.openai, sttModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <datalist id="openai-stt-models">
              <option value="gpt-4o-mini-transcribe" />
              <option value="gpt-4o-transcribe" />
              <option value="whisper-1" />
            </datalist>
          </div>

          <div>
            <label htmlFor="openai-llm" className="block text-neutral-400 mb-1">LLM Polish Model</label>
            <input
              id="openai-llm"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="gpt-4o-mini"
              value={settings.openai.llmModel}
              onChange={(e) =>
                onUpdate({ openai: { ...settings.openai, llmModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 5. Google Gemini */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-sky-600/20 text-sky-400 flex items-center justify-center font-bold text-xs">
              GM
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Google Gemini</h3>
              <p className="text-xs text-neutral-400">Direct Multimodal Audio & Gemini Flash models</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('gemini')}
            disabled={Boolean(testingProviders.gemini) || !settings.gemini.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.gemini ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('gemini')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="flex justify-between items-center mb-1">
              <label htmlFor="gemini-key" className="text-neutral-400">Gemini API Key</label>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-sky-400 hover:underline flex items-center gap-1 text-[11px]"
              >
                Get Free API Key <ExternalLink size={10} aria-hidden="true" />
              </a>
            </div>
            <div className="relative">
              <input
                id="gemini-key"
                type={visibleKeys.gemini ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="AIza..."
                value={settings.gemini.apiKey}
                onChange={(e) =>
                  onUpdate({ gemini: { ...settings.gemini, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('gemini', 'Gemini API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="gemini-model" className="block text-neutral-400 mb-1">Gemini Model</label>
            <input
              id="gemini-model"
              list="gemini-models"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="gemini-2.5-flash"
              value={settings.gemini.model}
              onChange={(e) =>
                onUpdate({ gemini: { ...settings.gemini, model: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <datalist id="gemini-models">
              <option value="gemini-2.5-flash" />
              <option value="gemini-2.5-flash-lite" />
              <option value="gemini-2.0-flash" />
            </datalist>
          </div>
        </div>
      </div>

      {/* 6. Anthropic Claude */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-amber-600/20 text-amber-400 flex items-center justify-center font-bold text-xs">
              CL
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Anthropic Claude</h3>
              <p className="text-xs text-neutral-400">Claude Haiku & Sonnet for prompt transformations</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('anthropic')}
            disabled={Boolean(testingProviders.anthropic) || !settings.anthropic.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.anthropic ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('anthropic')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <div className="flex justify-between items-center mb-1">
              <label htmlFor="anthropic-key" className="text-neutral-400">Anthropic API Key</label>
              <a
                href="https://console.anthropic.com/settings/keys"
                target="_blank"
                rel="noreferrer"
                className="text-amber-400 hover:underline flex items-center gap-1 text-[11px]"
              >
                Get API Key <ExternalLink size={10} aria-hidden="true" />
              </a>
            </div>
            <div className="relative">
              <input
                id="anthropic-key"
                type={visibleKeys.anthropic ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="sk-ant-..."
                value={settings.anthropic.apiKey}
                onChange={(e) =>
                  onUpdate({ anthropic: { ...settings.anthropic, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('anthropic', 'Anthropic API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="anthropic-model" className="block text-neutral-400 mb-1">Claude Model</label>
            <input
              id="anthropic-model"
              list="anthropic-models"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="claude-haiku-4-5"
              value={settings.anthropic.model}
              onChange={(e) =>
                onUpdate({ anthropic: { ...settings.anthropic, model: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <datalist id="anthropic-models">
              <option value="claude-haiku-4-5" />
              <option value="claude-sonnet-4-5" />
              <option value="claude-3-5-haiku-20241022" />
              <option value="claude-3-7-sonnet-20250219" />
            </datalist>
          </div>
        </div>
      </div>

      {/* 7. Deepgram */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-teal-600/20 text-teal-400 flex items-center justify-center font-bold text-xs">
              DG
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Deepgram</h3>
              <p className="text-xs text-neutral-400">Nova-2 & Nova-3 dedicated speech-to-text</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('deepgram')}
            disabled={Boolean(testingProviders.deepgram) || !settings.deepgram.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.deepgram ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('deepgram')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label htmlFor="deepgram-key" className="block text-neutral-400 mb-1">Deepgram API Key</label>
            <div className="relative">
              <input
                id="deepgram-key"
                type={visibleKeys.deepgram ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="Token ..."
                value={settings.deepgram.apiKey}
                onChange={(e) =>
                  onUpdate({ deepgram: { ...settings.deepgram, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('deepgram', 'Deepgram API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="deepgram-model" className="block text-neutral-400 mb-1">Model</label>
            <select
              id="deepgram-model"
              value={settings.deepgram.model}
              onChange={(e) =>
                onUpdate({ deepgram: { ...settings.deepgram, model: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
            >
              <option value="nova-3">nova-3 (Latest)</option>
              <option value="nova-2">nova-2 (General)</option>
            </select>
          </div>
        </div>
      </div>

      {/* 8. OpenRouter */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-purple-600/20 text-purple-400 flex items-center justify-center font-bold text-xs">
              OR
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">OpenRouter</h3>
              <p className="text-xs text-neutral-400">One key for 100+ AI models</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('openrouter')}
            disabled={Boolean(testingProviders.openrouter) || !settings.openrouter.apiKey.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.openrouter ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('openrouter')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label htmlFor="openrouter-key" className="block text-neutral-400 mb-1">OpenRouter API Key</label>
            <div className="relative">
              <input
                id="openrouter-key"
                type={visibleKeys.openrouter ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="sk-or-..."
                value={settings.openrouter.apiKey}
                onChange={(e) =>
                  onUpdate({ openrouter: { ...settings.openrouter, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('openrouter', 'OpenRouter API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="openrouter-model" className="block text-neutral-400 mb-1">Model Name</label>
            <input
              id="openrouter-model"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="anthropic/claude-3.5-sonnet"
              value={settings.openrouter.model}
              onChange={(e) =>
                onUpdate({ openrouter: { ...settings.openrouter, model: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 9. Cloudflare Workers AI & AI Gateway */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-orange-500/20 text-orange-400 flex items-center justify-center font-bold text-xs">
              CF
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Cloudflare Workers AI & Gateway</h3>
              <p className="text-xs text-neutral-400">Serverless Whisper (@cf/openai/whisper) & Llama 3.3 at the edge</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('cloudflare')}
            disabled={Boolean(testingProviders.cloudflare) || !settings.cloudflare.accountId.trim() || !settings.cloudflare.apiToken.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.cloudflare ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('cloudflare')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label htmlFor="cf-account" className="block text-neutral-400 mb-1">Account ID</label>
            <input
              id="cf-account"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="e.g. 1a2b3c4d5e6f7g8h9i0j..."
              value={settings.cloudflare.accountId}
              onChange={(e) =>
                onUpdate({ cloudflare: { ...settings.cloudflare, accountId: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>

          <div>
            <label htmlFor="cf-token" className="block text-neutral-400 mb-1">API Token</label>
            <div className="relative">
              <input
                id="cf-token"
                type={visibleKeys.cloudflare ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="Workers AI token"
                value={settings.cloudflare.apiToken}
                onChange={(e) =>
                  onUpdate({ cloudflare: { ...settings.cloudflare, apiToken: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
              />
              {renderEyeButton('cloudflare', 'Cloudflare API Token')}
            </div>
          </div>

          <div>
            <label htmlFor="cf-stt" className="block text-neutral-400 mb-1">STT Model (Whisper)</label>
            <input
              id="cf-stt"
              list="cf-stt-models"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="@cf/openai/whisper"
              value={settings.cloudflare.sttModel}
              onChange={(e) =>
                onUpdate({ cloudflare: { ...settings.cloudflare, sttModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
            <datalist id="cf-stt-models">
              <option value="@cf/openai/whisper" />
              <option value="@cf/openai/whisper-large-v3-turbo" />
            </datalist>
          </div>

          <div>
            <label htmlFor="cf-llm" className="block text-neutral-400 mb-1">LLM Model</label>
            <input
              id="cf-llm"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="@cf/meta/llama-3.3-70b-instruct"
              value={settings.cloudflare.llmModel}
              onChange={(e) =>
                onUpdate({ cloudflare: { ...settings.cloudflare, llmModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>

          <div className="col-span-2">
            <label htmlFor="cf-gateway" className="block text-neutral-400 mb-1">Cloudflare AI Gateway URL (Optional)</label>
            <input
              id="cf-gateway"
              type="url"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}"
              value={settings.cloudflare.gatewayUrl || ''}
              onChange={(e) =>
                onUpdate({ cloudflare: { ...settings.cloudflare, gatewayUrl: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 10. Custom OpenAI-Compatible Server (Ollama, vLLM, LM Studio, Cloudflare Worker, etc.) */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-neutral-700 text-neutral-200 flex items-center justify-center font-bold text-xs">
              ⚡️
            </div>
            <div>
              <h3 className="font-semibold text-sm text-neutral-100">Custom / Local Server</h3>
              <p className="text-xs text-neutral-400">Ollama, LM Studio, vLLM, Together AI, deployed Cloudflare Worker, or local Whisper server</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void runTest('custom')}
            disabled={Boolean(testingProviders.custom) || !settings.custom.baseUrl.trim()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {testingProviders.custom ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : null}
            Test Connection
          </button>
        </div>

        {renderTestBanner('custom')}

        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="col-span-2">
            <label htmlFor="custom-base" className="block text-neutral-400 mb-1">Server Base URL</label>
            <input
              id="custom-base"
              type="url"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="http://localhost:11434/v1"
              value={settings.custom.baseUrl}
              onChange={(e) =>
                onUpdate({ custom: { ...settings.custom, baseUrl: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>

          <div className="col-span-2">
            <label htmlFor="custom-key" className="block text-neutral-400 mb-1">API Key (Optional)</label>
            <div className="relative">
              <input
                id="custom-key"
                type={visibleKeys.custom ? 'text' : 'password'}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                placeholder="Optional Bearer token"
                value={settings.custom.apiKey}
                onChange={(e) =>
                  onUpdate({ custom: { ...settings.custom, apiKey: e.target.value } })
                }
                className="w-full px-3 py-2 pr-9 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200"
              />
              {renderEyeButton('custom', 'Custom Server API Key')}
            </div>
          </div>

          <div>
            <label htmlFor="custom-stt" className="block text-neutral-400 mb-1">STT Model Name</label>
            <input
              id="custom-stt"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="whisper"
              value={settings.custom.sttModel}
              onChange={(e) =>
                onUpdate({ custom: { ...settings.custom, sttModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>

          <div>
            <label htmlFor="custom-llm" className="block text-neutral-400 mb-1">LLM Model Name</label>
            <input
              id="custom-llm"
              type="text"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              placeholder="llama3"
              value={settings.custom.llmModel}
              onChange={(e) =>
                onUpdate({ custom: { ...settings.custom, llmModel: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg bg-neutral-800/80 border border-neutral-700 focus:border-blue-500 focus:outline-none text-neutral-200 font-mono"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
