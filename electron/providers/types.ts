export type STTProviderId =
  | 'azure'
  | 'vercel'
  | 'groq'
  | 'openai'
  | 'gemini'
  | 'deepgram'
  | 'cloudflare'
  | 'custom'
  | 'local';

export type LLMProviderId =
  | 'none'
  | 'azure'
  | 'vercel'
  | 'groq'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'cloudflare'
  | 'custom';

export interface AzureConfig {
  endpoint: string;       // e.g. https://my-resource.openai.azure.com
  apiKey: string;
  deployment: string;     // STT deployment (e.g. whisper)
  llmDeployment: string;  // LLM deployment (e.g. gpt-4o)
  apiVersion: string;     // e.g. 2024-06-01
}

export interface VercelGatewayConfig {
  baseUrl: string;        // e.g. https://ai-gateway.vercel.sh/v1 or custom gateway
  apiKey: string;
  sttModel: string;       // e.g. microsoft/mai-transcribe-2.5
  llmModel: string;       // e.g. openai/gpt-4o
}

export interface GroqConfig {
  apiKey: string;
  sttModel: string;       // whisper-large-v3 or whisper-large-v3-turbo
  llmModel: string;       // llama-3.3-70b-versatile
}

export interface OpenAIConfig {
  apiKey: string;
  baseUrl?: string;       // optional proxy baseUrl
  sttModel: string;       // whisper-1, gpt-4o-mini-transcribe
  llmModel: string;       // gpt-4o, gpt-4o-mini
}

export interface GeminiConfig {
  apiKey: string;
  model: string;          // gemini-2.5-flash, gemini-2.0-flash
}

export interface AnthropicConfig {
  apiKey: string;
  model: string;          // claude-haiku-4-5, claude-3-5-haiku-20241022
}

export interface DeepgramConfig {
  apiKey: string;
  model: string;          // nova-3, nova-2
}

export interface OpenRouterConfig {
  apiKey: string;
  model: string;          // e.g. anthropic/claude-3.5-sonnet
}

export interface CustomProviderConfig {
  baseUrl: string;        // e.g. http://localhost:11434/v1
  apiKey: string;
  sttModel: string;
  llmModel: string;
  customHeaders?: Record<string, string>;
}

export interface CloudflareConfig {
  accountId: string;      // Cloudflare Account ID
  apiToken: string;       // Cloudflare API Token (Workers AI Read/Edit permissions)
  sttModel: string;       // e.g. "@cf/openai/whisper" or "@cf/openai/whisper-large-v3-turbo"
  llmModel: string;       // e.g. "@cf/meta/llama-3.3-70b-instruct"
  gatewayUrl?: string;    // Optional Cloudflare AI Gateway URL
}

export interface PromptPreset {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  isBuiltIn?: boolean;
  customized?: boolean;
}

export interface VocabularyEntry {
  term: string;
  replacement?: string;   // Optional canonical post-STT replacement (e.g. "Versacell" -> "Vercel")
}

export interface VoiceSnippet {
  id: string;
  trigger: string;        // Spoken phrase (e.g. "my calendar link")
  expansion: string;      // Inserted text (e.g. "https://cal.com/me")
  enabled: boolean;
}

export interface AppMatchRule {
  id: string;
  name: string;
  appPattern: string;     // Substring/regex matched against bundleId or app name
  presetId: string;
  llmProvider?: LLMProviderId;
  accountId?: string;
  enabled: boolean;
}

export interface ProviderAccount {
  id: string;
  label: string;          // e.g. "Work Vercel", "Personal Groq"
  provider: STTProviderId | LLMProviderId;
  enabled: boolean;
  priority: number;       // Lower = higher priority in failover chain
  endpoint?: string;      // Azure endpoint, Vercel baseUrl, OpenAI baseUrl, or Custom baseUrl
  accountId?: string;     // Cloudflare Account ID
  gatewayUrl?: string;    // Cloudflare AI Gateway URL
  sttModel?: string;
  llmModel?: string;
  apiVersion?: string;    // Azure API version
  hasSecret?: boolean;    // True when key/token is stored in Keychain / safeStorage
  monthlyBudgetUsd?: number;
}

export interface WorkspaceProfile {
  id: string;
  name: string;
  description?: string;
  activeSttProvider: STTProviderId;
  activeLlmProvider: LLMProviderId;
  activePresetId: string;
  activeSttAccountId?: string;
  activeLlmAccountId?: string;
  offlineOnly?: boolean;
}

export interface FailedAudioRecord {
  id: string;
  timestamp: number;
  durationSeconds: number;
  mimeType: string;
  filePath: string;
  error: string;
  provider: string;
  targetApp?: string;
}

export interface StageTimings {
  sttMs?: number;
  llmMs?: number;
  pasteMs?: number;
  totalMs?: number;
}

export interface AppSettings {
  hotkey: string;
  hotkeyMode: 'toggle' | 'pushToTalk';
  autoPaste: boolean;
  copyToClipboard: boolean;
  soundEffects: boolean;
  openAtLogin: boolean;
  activePresetId: string;
  activeSttProvider: STTProviderId;
  activeLlmProvider: LLMProviderId;

  // Phase 1: MAI 2.5, Language, Dictionary, Macros & Mic
  language: string;                     // 'auto' or ISO code like 'en', 'es', 'he', 'fr'
  maiStyle: 'auto' | 'clean' | 'verbatim';
  maiDiarization: boolean;
  vocabulary: VocabularyEntry[];
  snippets: VoiceSnippet[];
  audioInputDeviceId: string;           // '' = macOS default input

  // Phase 2: Multi-Account Vault, Profiles & Failover
  accounts: ProviderAccount[];
  activeSttAccountId: string;           // '' = use legacy provider config
  activeLlmAccountId: string;           // '' = use legacy provider config
  autoFailover: boolean;
  failoverAccountIds: string[];
  profiles: WorkspaceProfile[];
  activeProfileId: string;

  // Phase 3 & 4: Speed, Compression & Smart AI Matching
  compressRestAudio: boolean;           // Use Opus/WebM compression for REST STT (8-10x smaller)
  liveCaptions: boolean;                // Show partial streaming text in floating HUD
  smartShortUtteranceSkipLlm: boolean;  // Skip cloud LLM for short (<15 words) Clean & Polish replies
  appMatchingEnabled: boolean;
  appRules: AppMatchRule[];

  // Legacy / primary provider configs
  azure: AzureConfig;
  vercel: VercelGatewayConfig;
  groq: GroqConfig;
  openai: OpenAIConfig;
  gemini: GeminiConfig;
  anthropic: AnthropicConfig;
  deepgram: DeepgramConfig;
  openrouter: OpenRouterConfig;
  cloudflare: CloudflareConfig;
  custom: CustomProviderConfig;

  presets: PromptPreset[];
}

export interface DictationRecord {
  id: string;
  timestamp: number;
  durationSeconds: number;
  rawTranscript: string;
  finalOutput: string;
  sttProvider: STTProviderId;
  sttModel: string;
  llmProvider: LLMProviderId;
  llmModel?: string;
  presetId: string;
  presetName: string;
  charCount: number;
  wordCount: number;
  accountId?: string;
  accountLabel?: string;
  targetApp?: string;
  detectedLanguage?: string;
  timings?: StageTimings;
  estimatedCostUsd?: number;
}

export type HUDState =
  | { status: 'idle' }
  | { status: 'listening'; elapsedSeconds: number; partialText?: string }
  | { status: 'transcribing'; providerName: string }
  | { status: 'polishing'; providerName: string; presetName: string }
  | { status: 'pasted'; previewText: string }
  | { status: 'copied'; previewText: string }
  | { status: 'error'; message: string };

export interface ProviderUsage {
  seconds: number;
  dictations: number;
  words: number;
  totalLatencyMs?: number;
  estimatedCostUsd?: number;
}

export interface AccountUsage extends ProviderUsage {
  label: string;
  provider: string;
  avgLatencyMs: number;
}

export interface UsageStats {
  totalSeconds: number;
  totalMinutes: number;
  totalHours: number;
  totalDictations: number;
  totalWords: number;
  totalCharacters: number;
  estimatedTypingMinutesSaved: number;
  totalEstimatedCostUsd: number;
  byProvider: Record<string, ProviderUsage>;
  byAccount: Record<string, AccountUsage>;
  lastDictationTimestamp?: number;
}
