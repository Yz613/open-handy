import {
  AppSettings,
  LLMProviderId,
  PromptPreset,
  ProviderAccount,
  STTProviderId,
} from './types';
import { AppStore } from '../store';
import { TargetAppSnapshot } from '../injector';
import { deriveVercelTranscriptionUrls } from './http';

const STT_CAPABLE_PROVIDERS = new Set<string>([
  'azure',
  'vercel',
  'groq',
  'openai',
  'gemini',
  'deepgram',
  'cloudflare',
  'custom',
  'local',
]);

export interface ExecutionCandidate {
  key: string;
  accountId?: string;
  accountLabel: string;
  provider: STTProviderId;
  settings: AppSettings;
}

export interface ContextMatchResult {
  presetId: string;
  llmProvider?: LLMProviderId;
  accountId?: string;
  matchedRuleName?: string;
}

/**
 * Overlays a named ProviderAccount + its Keychain secret onto a shallow-cloned AppSettings
 * so all existing provider implementations can execute against any account cleanly.
 */
export function buildSettingsForAccount(
  baseSettings: AppSettings,
  account: ProviderAccount,
  secret: string,
  role: 'stt' | 'llm'
): AppSettings {
  const next: AppSettings = {
    ...baseSettings,
    activeSttProvider: role === 'stt' ? (account.provider as STTProviderId) : baseSettings.activeSttProvider,
    activeLlmProvider: role === 'llm' ? (account.provider as LLMProviderId) : baseSettings.activeLlmProvider,
  };

  switch (account.provider) {
    case 'azure':
      next.azure = {
        ...baseSettings.azure,
        endpoint: account.endpoint?.trim() || baseSettings.azure.endpoint,
        apiKey: secret || baseSettings.azure.apiKey,
        deployment: account.sttModel?.trim() || baseSettings.azure.deployment,
        llmDeployment: account.llmModel?.trim() || baseSettings.azure.llmDeployment,
        apiVersion: account.apiVersion?.trim() || baseSettings.azure.apiVersion,
      };
      break;
    case 'vercel':
      next.vercel = {
        ...baseSettings.vercel,
        baseUrl: account.endpoint?.trim() || baseSettings.vercel.baseUrl,
        apiKey: secret || baseSettings.vercel.apiKey,
        sttModel: account.sttModel?.trim() || baseSettings.vercel.sttModel,
        llmModel: account.llmModel?.trim() || baseSettings.vercel.llmModel,
      };
      break;
    case 'groq':
      next.groq = {
        ...baseSettings.groq,
        apiKey: secret || baseSettings.groq.apiKey,
        sttModel: account.sttModel?.trim() || baseSettings.groq.sttModel,
        llmModel: account.llmModel?.trim() || baseSettings.groq.llmModel,
      };
      break;
    case 'openai':
      next.openai = {
        ...baseSettings.openai,
        apiKey: secret || baseSettings.openai.apiKey,
        baseUrl: account.endpoint?.trim() || baseSettings.openai.baseUrl,
        sttModel: account.sttModel?.trim() || baseSettings.openai.sttModel,
        llmModel: account.llmModel?.trim() || baseSettings.openai.llmModel,
      };
      break;
    case 'gemini':
      next.gemini = {
        ...baseSettings.gemini,
        apiKey: secret || baseSettings.gemini.apiKey,
        model: (role === 'stt' ? account.sttModel : account.llmModel)?.trim() || account.sttModel?.trim() || account.llmModel?.trim() || baseSettings.gemini.model,
      };
      break;
    case 'anthropic':
      next.anthropic = {
        ...baseSettings.anthropic,
        apiKey: secret || baseSettings.anthropic.apiKey,
        model: account.llmModel?.trim() || baseSettings.anthropic.model,
      };
      break;
    case 'deepgram':
      next.deepgram = {
        ...baseSettings.deepgram,
        apiKey: secret || baseSettings.deepgram.apiKey,
        model: account.sttModel?.trim() || baseSettings.deepgram.model,
      };
      break;
    case 'openrouter':
      next.openrouter = {
        ...baseSettings.openrouter,
        apiKey: secret || baseSettings.openrouter.apiKey,
        model: account.llmModel?.trim() || baseSettings.openrouter.model,
      };
      break;
    case 'cloudflare':
      next.cloudflare = {
        ...baseSettings.cloudflare,
        accountId: account.accountId?.trim() || baseSettings.cloudflare.accountId,
        apiToken: secret || baseSettings.cloudflare.apiToken,
        sttModel: account.sttModel?.trim() || baseSettings.cloudflare.sttModel,
        llmModel: account.llmModel?.trim() || baseSettings.cloudflare.llmModel,
        gatewayUrl: account.gatewayUrl?.trim() || baseSettings.cloudflare.gatewayUrl,
      };
      break;
    case 'custom':
      next.custom = {
        ...baseSettings.custom,
        baseUrl: account.endpoint?.trim() || baseSettings.custom.baseUrl,
        apiKey: secret || baseSettings.custom.apiKey,
        sttModel: account.sttModel?.trim() || baseSettings.custom.sttModel,
        llmModel: account.llmModel?.trim() || baseSettings.custom.llmModel,
      };
      break;
    default:
      break;
  }

  return next;
}

/**
 * Runtime health & cooldown tracker for multi-account failover.
 */
export class AccountHealthTracker {
  private cooldowns = new Map<string, { until: number; reason: string }>();

  public isInCooldown(key: string, now: number = Date.now()): boolean {
    const entry = this.cooldowns.get(key);
    if (!entry) return false;
    if (now >= entry.until) {
      this.cooldowns.delete(key);
      return false;
    }
    return true;
  }

  public recordSuccess(key: string): void {
    this.cooldowns.delete(key);
  }

  public recordFailure(key: string, errorMessage: string, now: number = Date.now()): number {
    const lower = (errorMessage || '').toLowerCase();
    let durationMs = 20_000; // Default 20s cooldown for transient 5xx / timeout
    if (lower.includes('(429)') || lower.includes('rate limit') || lower.includes('quota')) {
      durationMs = 60_000; // 60s cooldown on rate limit
    } else if (lower.includes('(401)') || lower.includes('(402)') || lower.includes('(403)') || lower.includes('unauthorized')) {
      durationMs = 5 * 60_000; // 5m cooldown on auth / billing failure
    }
    const until = now + durationMs;
    this.cooldowns.set(key, { until, reason: errorMessage.slice(0, 100) });
    return until;
  }

  public getSnapshot(now: number = Date.now()): Record<string, { remainingSeconds: number; reason: string }> {
    const out: Record<string, { remainingSeconds: number; reason: string }> = {};
    for (const [k, v] of this.cooldowns.entries()) {
      if (now < v.until) {
        out[k] = { remainingSeconds: Math.ceil((v.until - now) / 1000), reason: v.reason };
      } else {
        this.cooldowns.delete(k);
      }
    }
    return out;
  }
}

export const accountHealth = new AccountHealthTracker();

/**
 * Builds an ordered list of STT execution candidates (primary + failover accounts),
 * skipping disabled accounts and putting cooled-down accounts at the end as last resort.
 */
export function buildSttExecutionPlan(
  settings: AppSettings,
  store: AppStore,
  health: AccountHealthTracker = accountHealth,
  preferredAccountId?: string
): ExecutionCandidate[] {
  const activeProfile = settings.profiles.find((p) => p.id === settings.activeProfileId);
  if (activeProfile?.offlineOnly || settings.activeSttProvider === 'local') {
    return [
      {
        key: 'local',
        accountLabel: 'Apple macOS Speech',
        provider: 'local',
        settings: { ...settings, activeSttProvider: 'local' },
      },
    ];
  }

  const seen = new Set<string>();
  const healthy: ExecutionCandidate[] = [];
  const cooling: ExecutionCandidate[] = [];

  const pushAccount = (account: ProviderAccount) => {
    if (!account.enabled || !STT_CAPABLE_PROVIDERS.has(account.provider)) return;
    const key = `account:${account.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const secret = store.getAccountSecret(account.id);
    const candidate: ExecutionCandidate = {
      key,
      accountId: account.id,
      accountLabel: account.label,
      provider: account.provider as STTProviderId,
      settings: buildSettingsForAccount(settings, account, secret, 'stt'),
    };
    if (health.isInCooldown(key)) {
      cooling.push(candidate);
    } else {
      healthy.push(candidate);
    }
  };

  // 1. Preferred account (from app-context rule or activeSttAccountId)
  const targetAccountId = preferredAccountId || settings.activeSttAccountId;
  if (targetAccountId) {
    const primaryAccount = settings.accounts.find((a) => a.id === targetAccountId);
    if (primaryAccount) {
      pushAccount(primaryAccount);
    }
  }

  // 2. Active legacy provider config (if no primary account selected or as primary fallback)
  const legacyKey = `default:${settings.activeSttProvider}`;
  if (!seen.has(legacyKey)) {
    seen.add(legacyKey);
    const legacyCandidate: ExecutionCandidate = {
      key: legacyKey,
      accountLabel: `${settings.activeSttProvider.toUpperCase()} (Default)`,
      provider: settings.activeSttProvider,
      settings,
    };
    if (health.isInCooldown(legacyKey)) {
      cooling.push(legacyCandidate);
    } else {
      healthy.push(legacyCandidate);
    }
  }

  // 3. Failover accounts when autoFailover is enabled
  if (settings.autoFailover) {
    for (const id of settings.failoverAccountIds || []) {
      const acct = settings.accounts.find((a) => a.id === id);
      if (acct) pushAccount(acct);
    }
    const remainingByPriority = [...settings.accounts]
      .filter((a) => a.enabled && STT_CAPABLE_PROVIDERS.has(a.provider))
      .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
    for (const acct of remainingByPriority) {
      pushAccount(acct);
    }
  }

  return [...healthy, ...cooling];
}

/**
 * Matches the focused macOS application (bundleId / app name) against user AppMatchRules
 * to automatically select the ideal preset, LLM, or account for that app.
 */
export function resolveContextMatch(
  target: TargetAppSnapshot | null | undefined,
  settings: AppSettings
): ContextMatchResult {
  const fallback: ContextMatchResult = { presetId: settings.activePresetId };
  if (!settings.appMatchingEnabled || !target) return fallback;

  const haystack = `${target.bundleId || ''} ${target.app || ''}`.trim().toLowerCase();
  if (!haystack) return fallback;

  for (const rule of settings.appRules || []) {
    if (!rule.enabled || !rule.appPattern?.trim()) continue;
    try {
      const regex = new RegExp(rule.appPattern.trim(), 'i');
      if (regex.test(haystack)) {
        return {
          presetId: rule.presetId || settings.activePresetId,
          llmProvider: rule.llmProvider,
          accountId: rule.accountId,
          matchedRuleName: rule.name,
        };
      }
    } catch {
      if (haystack.includes(rule.appPattern.trim().toLowerCase())) {
        return {
          presetId: rule.presetId || settings.activePresetId,
          llmProvider: rule.llmProvider,
          accountId: rule.accountId,
          matchedRuleName: rule.name,
        };
      }
    }
  }

  return fallback;
}

/**
 * Skips cloud LLM latency for short (<15 words) Clean & Polish utterances that do not
 * contain complex self-corrections, running the 0ms on-device polisher instead.
 */
export function shouldSkipCloudLlmForShortUtterance(
  rawTranscript: string,
  preset: PromptPreset | undefined,
  settings: AppSettings
): boolean {
  if (!settings.smartShortUtteranceSkipLlm) return false;
  if (!preset || preset.id !== 'clean') return false;
  const words = rawTranscript.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length >= 15) return false;
  // If the speaker used complex restructuring cues, let the LLM handle it
  if (/\b(actually|instead|rephrase|make it sound|translate)\b/i.test(rawTranscript)) {
    return false;
  }
  return true;
}

/**
 * Estimates dictation cost in USD based on published per-hour STT rates.
 */
export function estimateDictationCostUsd(
  provider: STTProviderId,
  model: string,
  durationSeconds: number
): number {
  const hours = Math.max(0, durationSeconds) / 3600;
  let ratePerHour = 0;

  switch (provider) {
    case 'vercel':
      ratePerHour = model.includes('mai-transcribe-2.5') ? 0.10 : 0.18;
      break;
    case 'groq':
      ratePerHour = model.includes('turbo') ? 0.04 : 0.111;
      break;
    case 'openai':
      ratePerHour = model.includes('mini') ? 0.18 : 0.36;
      break;
    case 'azure':
      ratePerHour = 0.36;
      break;
    case 'deepgram':
      ratePerHour = model.includes('nova-3') ? 0.258 : 0.258;
      break;
    case 'gemini':
      ratePerHour = 0.05;
      break;
    case 'cloudflare':
      ratePerHour = 0.03;
      break;
    case 'local':
    case 'custom':
    default:
      ratePerHour = 0;
      break;
  }

  return Math.round(hours * ratePerHour * 100000) / 100000;
}

const lastPrewarmAt = new Map<string, number>();

/**
 * Speculatively warms DNS + TCP + TLS 1.3 connections to active STT & LLM origins
 * while the user is speaking, shaving 100-250ms off the post-recording hot path.
 */
export function prewarmProviderConnections(settings: AppSettings): void {
  const origins = new Set<string>();

  const addOrigin = (urlStr?: string) => {
    if (!urlStr) return;
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid URL
    }
  };

  switch (settings.activeSttProvider) {
    case 'vercel':
      addOrigin(deriveVercelTranscriptionUrls(settings.vercel.baseUrl).restUrl);
      break;
    case 'groq':
      addOrigin('https://api.groq.com');
      break;
    case 'openai':
      addOrigin(settings.openai.baseUrl || 'https://api.openai.com');
      break;
    case 'azure':
      addOrigin(settings.azure.endpoint);
      break;
    case 'gemini':
      addOrigin('https://generativelanguage.googleapis.com');
      break;
    case 'deepgram':
      addOrigin('https://api.deepgram.com');
      break;
    case 'cloudflare':
      addOrigin(settings.cloudflare.gatewayUrl || 'https://api.cloudflare.com');
      break;
    case 'custom':
      addOrigin(settings.custom.baseUrl);
      break;
    default:
      break;
  }

  switch (settings.activeLlmProvider) {
    case 'groq':
      addOrigin('https://api.groq.com');
      break;
    case 'openai':
      addOrigin(settings.openai.baseUrl || 'https://api.openai.com');
      break;
    case 'anthropic':
      addOrigin('https://api.anthropic.com');
      break;
    case 'gemini':
      addOrigin('https://generativelanguage.googleapis.com');
      break;
    case 'openrouter':
      addOrigin('https://openrouter.ai');
      break;
    case 'vercel':
      addOrigin(settings.vercel.baseUrl || 'https://ai-gateway.vercel.sh');
      break;
    default:
      break;
  }

  const now = Date.now();
  for (const origin of origins) {
    const prev = lastPrewarmAt.get(origin) || 0;
    if (now - prev < 45_000) continue; // Keep-alive stays warm for ~45-60s
    lastPrewarmAt.set(origin, now);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    fetch(origin, { method: 'HEAD', signal: controller.signal })
      .then((res) => { res.body?.cancel().catch(() => {}); })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  }
}
