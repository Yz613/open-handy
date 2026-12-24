import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  AppSettings,
  DictationRecord,
  PromptPreset,
  UsageStats,
  ProviderUsage,
  AccountUsage,
  VocabularyEntry,
  VoiceSnippet,
  AppMatchRule,
  ProviderAccount,
  WorkspaceProfile,
  FailedAudioRecord,
} from './providers/types';
import { SecretsVault } from './secrets';

function getUserDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.app && typeof electron.app.getPath === 'function') {
      return electron.app.getPath('userData');
    }
  } catch {
    // Fallback if running outside Electron
  }
  return path.join(process.env.HOME || '.', '.open-handy');
}

export const BUILTIN_PRESETS: PromptPreset[] = [
  {
    id: 'clean',
    name: 'Clean & Polish',
    description: 'Removes filler words (um, uh, like), cleans speech restarts and self-corrections while preserving authentic tone.',
    systemPrompt: `You are an expert speech-to-text post-processor.
Your job is to apply light post-processing to raw transcribed speech to produce clean, natural text while strictly preserving the speaker's authentic voice, tone, vocabulary, and meaning.

Rules:
1. Remove filler words and verbal hesitations (e.g., "um", "uh", "uhh", "er", "ah", "you know", and "like" when used purely as a filler pause).
2. Handle false starts, self-corrections, and thought restarts:
   - When the speaker hesitates, repeats themselves, or corrects what they just said (e.g., "it will, actually it will do this", or "I think we should do option A, or actually let's do option B"), take out the abandoned first part and keep only the final corrected statement that was spoken a second time.
   - Remove accidental duplicate words and stutters (e.g., "the the" -> "the", "I I" -> "I").
3. Lists & Enumerations:
   - When the speaker dictates a sequence of steps, numbered items, or a list (e.g., "first ..., second ...", "number one ..., number two ...", "tasks: X, Y, and Z", or "do this, this, and this" when clearly meant as distinct items), format them into a clean markdown list (numbered 1. / 2. for steps or bulleted - for item lists).
4. Apply natural punctuation, capitalization, and sentence boundaries.
5. Light post-processing only: DO NOT heavily rewrite, do NOT summarize, do NOT embellish, do NOT explain, and DO NOT convert casual speech into formal corporate jargon. Keep the speaker's own phrasing and intent intact.
6. Output ONLY the cleaned text. Never add conversational preamble, quotes, or meta-comments.`,
    isBuiltIn: true
  },
  {
    id: 'raw',
    name: 'Raw Transcript',
    description: 'Outputs exactly what was transcribed with no post-processing modification.',
    systemPrompt: '',
    isBuiltIn: true
  },
  {
    id: 'email',
    name: 'Professional Email',
    description: 'Transforms spoken thoughts into a well-crafted, polite business email.',
    systemPrompt: `You are an executive communications assistant. Convert the user's spoken thoughts into a clear, professional, and courteous email.
Include:
- A concise Subject line (Subject: ...)
- Professional greeting
- Clearly structured paragraphs
- Professional closing and sign-off placeholder.
Output ONLY the formatted email text with no commentary.`,
    isBuiltIn: true
  },
  {
    id: 'notes',
    name: 'Meeting & Action Notes',
    description: 'Extracts key points, decisions, and action items into clean bullet points.',
    systemPrompt: `You are a high-level executive assistant. Convert the spoken dictation into structured meeting notes:
- **Key Takeaways** (bullet points)
- **Discussion Points** (concise summary)
- **Action Items** (with checkboxes [ ])
Output ONLY the markdown notes with no commentary.`,
    isBuiltIn: true
  },
  {
    id: 'code',
    name: 'Developer & Technical',
    description: 'Formats code concepts, identifiers (camelCase/snake_case), and markdown code blocks.',
    systemPrompt: `You are a software engineer assistant. Convert spoken dictation into technical documentation, comments, or code.
- Format variable names, functions, and file paths using backticks (e.g. \`handleSubmit\`, \`main.ts\`).
- If code is dictated, place it inside appropriate markdown fenced code blocks with language identifiers.
- Format git commands or shell scripts properly.
Output ONLY the formatted technical text with no conversational intro.`,
    isBuiltIn: true
  }
];

/**
 * Formats spoken lists, enumerations, and bullet items into clean markdown lists.
 */
export function formatListsLocally(text: string): string {
  if (!text || !text.trim()) return text;

  // 1. Spoken numbered/step lists: "Number one, ... Number two, ..." or "Step one, ... Step two, ..."
  const numWords = '(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
  const numRegex = new RegExp(`(?:^|[.!?\\n]\\s*)(?:number\\s+${numWords}|step\\s+${numWords})[,\\s:]+`, 'gi');
  const numMatches = [...text.matchAll(numRegex)];
  if (numMatches.length >= 2) {
    const preamble = text.slice(0, numMatches[0].index).trim();
    const items: string[] = [];
    for (let i = 0; i < numMatches.length; i++) {
      const start = (numMatches[i].index ?? 0) + numMatches[i][0].length;
      const end = i < numMatches.length - 1 ? (numMatches[i + 1].index ?? text.length) : text.length;
      let item = text.slice(start, end).trim().replace(/[.,;]+$/, '');
      if (item) items.push(item.charAt(0).toUpperCase() + item.slice(1));
    }
    const listLines = items.map((it, idx) => `${idx + 1}. ${it}`).join('\n');
    return preamble ? `${preamble}\n\n${listLines}` : listLines;
  }

  // 2. Ordinals: "First(ly)( of all)?, ... Second(ly)?, ... Third(ly)?..."
  const hasFirst = /\b(?:first(?: of all)?|firstly)\b/i.test(text);
  const hasSecond = /\b(?:second|secondly)\b/i.test(text);
  if (hasFirst && hasSecond) {
    const ordRegex = /(?:^|[.!?\n]\s*)(?:first(?: of all)?|firstly|second|secondly|third|thirdly|fourth|fourthly|fifth|fifthly|finally|lastly)[,\s:]+/gi;
    const ordMatches = [...text.matchAll(ordRegex)];
    if (ordMatches.length >= 2) {
      const preamble = text.slice(0, ordMatches[0].index).trim();
      const items: string[] = [];
      for (let i = 0; i < ordMatches.length; i++) {
        const start = (ordMatches[i].index ?? 0) + ordMatches[i][0].length;
        const end = i < ordMatches.length - 1 ? (ordMatches[i + 1].index ?? text.length) : text.length;
        let item = text.slice(start, end).trim().replace(/[.,;]+$/, '');
        if (item) items.push(item.charAt(0).toUpperCase() + item.slice(1));
      }
      const listLines = items.map((it, idx) => `${idx + 1}. ${it}`).join('\n');
      return preamble ? `${preamble}\n\n${listLines}` : listLines;
    }
  }

  // 3. Colon list lead-ins: "Tasks to do: A, B, and C" / "Do the following: X, Y, and Z"
  const colonMatch = text.match(/^(.*?(?:list|following|things to do|tasks to do|tasks|todo|to-do|checklist|we need to))(?:\s+(?:of|with))?\s*:\s*(.+)$/i);
  if (colonMatch) {
    const preamble = colonMatch[1].trim() + ':';
    const rest = colonMatch[2].trim();
    const rawItems = rest
      .split(/(?:,\s*(?:and\s+)?|\s+and\s+)/i)
      .map(s => s.trim().replace(/[.,;]+$/, ''))
      .filter(Boolean);
    if (rawItems.length >= 2) {
      const listLines = rawItems.map(item => `- ${item.charAt(0).toUpperCase() + item.slice(1)}`).join('\n');
      return `${preamble}\n\n${listLines}`;
    }
  }

  // 4. Ensure bullet items are properly capitalized
  if (text.includes('\n- ') || text.startsWith('- ')) {
    text = text.replace(/(^|\n)(-\s+)([a-z])/g, (_m, p1, p2, l) => p1 + p2 + l.toUpperCase());
  }

  return text;
}

const LEGITIMATE_DOUBLES = new Set([
  'had',
  'that',
  'can',
  'bye',
  'ha',
  'no',
  'very',
  'really',
  'so',
  'much',
  'too',
  'well',
  'now',
  'there',
  'here',
  'hey',
  'oh',
  'yes',
  'yeah',
  'okay',
  'ok',
]);

/**
 * Fast, deterministic on-device speech cleanup and polishing:
 * - Strips filler words (um, uh, er, ah, you know, etc.) while preserving real words (e.g. "ER")
 * - Strips immediate stutters & clipped speech false starts ("the the the" -> "the", "twin- " -> "")
 * - Preserves compound words ("on-device") and suspended hyphens ("pre- and post-processing")
 * - Preserves legitimate English doubles ("had had", "that that") and non-filler "like" ("fruits, like apples")
 * - Preserves intentional paragraph breaks and newlines
 * - Automatically formats spoken enumerations and list sequences into markdown lists
 * - Cleans commas, pauses, spaces, and punctuation artifacts
 * - Ensures proper capitalization after sentence boundaries
 */
export function cleanSpeechLocally(text: string): string {
  if (!text || !text.trim()) return text;

  let cleaned = text.replace(/\r\n/g, '\n');

  // 1. Spoken editing commands: "new paragraph" and "new line"
  cleaned = cleaned.replace(/[ \t]*[,.;:]?[ \t]*\bnew paragraph\b[ \t]*[,.:;]?[ \t]*/gi, '\n\n');
  cleaned = cleaned.replace(/[ \t]*[,.;:]?[ \t]*\bnew line\b[ \t]*[,.:;]?[ \t]*/gi, '\n');

  // 1b. Spoken explicit self-corrections: "scratch that" (drops preceding clause/sentence),
  // "wait no" / "no wait" (drops immediately preceding short phrase/word before the cue)
  cleaned = cleaned.replace(/[^.!?\n]+?,\s*\b(?:scratch that|never mind)\b[,.\s]*/gi, '');
  cleaned = cleaned.replace(/\b[a-zA-Z0-9$€£:]+\s*,\s*\b(?:wait no|no wait)\b,?\s+/gi, '');

  // 1c. Spoken bullet points & dashes: require explicit delimiter (:, ,, -) or "bullet point"
  // so normal sentences like "Bullet trains in Japan..." or "Dash to the store" are preserved.
  cleaned = cleaned.replace(
    /(?:^|[.!?\n]\s*)(?:bullet\s+point\s*[,:\-]?\s+|(?:bullet|dash)\s*[,:\-]\s+)/gi,
    '\n- '
  );

  // 2. Remove standalone hesitation / filler words: um+, uh+, hm+, ah+, err/er (lowercase/titlecase only so "ER" stays intact)
  cleaned = cleaned.replace(/\b(?:u+m+|u+h+|h+m+|a+h+h)\b[ \t]*,?[ \t]*/gi, '');
  cleaned = cleaned.replace(/\b(?:ah|er|err)\b[ \t]*,?[ \t]*/g, '');
  cleaned = cleaned.replace(/(?:^|[.!?\n][ \t]*)(?:Ah|Er|Err)\b[ \t]*,[ \t]*/g, '$1');

  // 3. Remove filler "you know" when used parenthetically or as a hesitation pause
  cleaned = cleaned.replace(/(?<!\b(?:as|do|did|if|don't|does|let|should|to)\s+),\s*you know\b,?[ \t]*/gi, ' ');
  cleaned = cleaned.replace(/(?<!\b(?:as|do|did|if|don't|does|let|should|to)\s+)\byou know,[ \t]*/gi, '');

  // 4. Remove filler "I mean" only at sentence start or parenthetically (", I mean,")
  // so self-corrections like "Bob, I mean Sarah" are not corrupted into "Bob Sarah".
  cleaned = cleaned.replace(/(?:^|[.!?\n][ \t]*)\bI mean\b,?[ \t]*/gi, '');
  cleaned = cleaned.replace(/,\s*\bI mean\b,\s*/gi, ', ');

  // 5. Remove filler "like" ONLY when parenthetically isolated on both sides (", like,")
  // or sentence-initial ("Like, ..."), never stripping "fruits, like apples" or "would like, if..."
  cleaned = cleaned.replace(/,\s*like,\s*/gi, ' ');
  cleaned = cleaned.replace(/(?:^|[.!?\n][ \t]*)like,[ \t]+/gi, '');
  cleaned = cleaned.replace(
    /(?<!\b(?:would|could|should|will|might|may|don't|doesn't|didn't|really|feel|feels|felt|look|looks|looked|sound|sounds|seem|seems|act|acts|just|more|most|something|anything|nothing|things|stuff))[ \t]+like,[ \t]+/gi,
    ' '
  );

  // 6. Clipped false-start words with trailing hyphens (e.g., "twin- the- the")
  // Lookahead ensures compound words ("on-device") and suspended hyphens ("pre- and post-") are preserved.
  cleaned = cleaned.replace(/\b\w+-(?=[ \t]+(?!(?:and|or|to)\b))/gi, '');

  // 7. Remove immediate duplicate/triple words (stutters): "the the the" -> "the"
  // while preserving valid English doubles like "had had", "that that".
  cleaned = cleaned.replace(/\b([a-zA-Z]+)(?:[ \t]+\1)+\b/gi, (match, word: string) => {
    if (LEGITIMATE_DOUBLES.has(word.toLowerCase())) return match;
    return word;
  });
  cleaned = cleaned.replace(/\b([a-zA-Z]+)(?:,[ \t]+\1)+\b/gi, (match, word: string) => {
    if (LEGITIMATE_DOUBLES.has(word.toLowerCase())) return match;
    return word;
  });

  // 8. Remove immediate 2-word phrase stutters: "it will, it will" -> "it will"
  cleaned = cleaned.replace(/\b([a-zA-Z]+[ \t]+[a-zA-Z]+)(?:,[ \t]+|[ \t]+)\1\b/gi, '$1');

  // 9. Clean up awkward horizontal spaces and punctuation artifacts while preserving newlines
  cleaned = cleaned.replace(/[ \t]{2,}/g, ' ');
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n');
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  cleaned = cleaned.replace(/[ \t]+([.,!?;:])/g, '$1');
  cleaned = cleaned.replace(/,\s*,/g, ',');
  cleaned = cleaned.replace(/,\s*\./g, '.');
  cleaned = cleaned.replace(/^[,.\s]+/, '');
  cleaned = cleaned.replace(/[,;\s]+$/, '');

  // 10. Ensure capitalization after sentence boundaries (. ! ?) and newlines
  cleaned = cleaned.replace(/(^|[.!?\n][ \t]*)([a-z])/g, (_m, prefix, letter) => prefix + letter.toUpperCase());

  // 11. Format lists (ordinals, numbers, colon lead-ins, spoken bullets)
  cleaned = formatListsLocally(cleaned);

  // 12. Final capitalization pass for the entire text
  if (cleaned.length > 0 && !cleaned.startsWith('-') && !cleaned.match(/^\d+\./)) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  return cleaned.trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Applies deterministic Personal Dictionary canonical replacements (e.g. "Versacell" -> "Vercel")
 * and Voice Snippets / macros (e.g. "my calendar link" -> "https://cal.com/...").
 */
export function applyVocabularyAndSnippets(
  text: string,
  vocabulary: VocabularyEntry[] = [],
  snippets: VoiceSnippet[] = []
): string {
  if (!text || !text.trim()) return text;
  let result = text;

  // 1. Canonical vocabulary replacements (longest term first to avoid partial overlaps)
  const replacementEntries = vocabulary
    .filter((v) => v.term?.trim() && v.replacement?.trim())
    .sort((a, b) => b.term.trim().length - a.term.trim().length);

  for (const entry of replacementEntries) {
    const pattern = new RegExp(`\\b${escapeRegExp(entry.term.trim())}\\b`, 'gi');
    result = result.replace(pattern, entry.replacement!.trim());
  }

  // 2. Spoken snippets / macros (enabled only, longest trigger first)
  const activeSnippets = snippets
    .filter((s) => s.enabled && s.trigger?.trim() && s.expansion !== undefined)
    .sort((a, b) => b.trigger.trim().length - a.trigger.trim().length);

  for (const snippet of activeSnippets) {
    const pattern = new RegExp(`\\b${escapeRegExp(snippet.trigger.trim())}\\b`, 'gi');
    result = result.replace(pattern, snippet.expansion);
  }

  return result;
}

export function normalizeVercelBaseUrl(url: string | undefined): string {
  const value = (url || '').trim();
  if (!value || value.includes('api.vercel.ai') || value.includes('gateway.ai.vercel.com')) {
    return 'https://ai-gateway.vercel.sh/v1';
  }
  return value.replace(/\/+$/, '');
}

export const DEFAULT_APP_RULES: AppMatchRule[] = [
  {
    id: 'rule_ide',
    name: 'IDEs & Terminals',
    appPattern: 'vscode|code|cursor|terminal|iterm|warp|xcode|zed',
    presetId: 'code',
    enabled: true,
  },
  {
    id: 'rule_email',
    name: 'Email Clients',
    appPattern: 'com.apple.mail|superhuman|spark|outlook|mimestream',
    presetId: 'email',
    enabled: true,
  },
  {
    id: 'rule_chat',
    name: 'Chat & Messaging',
    appPattern: 'slack|discord|messages|telegram|whatsapp|teams',
    presetId: 'clean',
    enabled: true,
  },
  {
    id: 'rule_notes',
    name: 'Notes & Knowledge Bases',
    appPattern: 'obsidian|notion|com.apple.notes|craft|bear',
    presetId: 'notes',
    enabled: false,
  },
];

export const DEFAULT_PROFILES: WorkspaceProfile[] = [
  {
    id: 'personal',
    name: 'Personal',
    description: 'Fast everyday dictation with your default cloud STT & polisher.',
    activeSttProvider: 'groq',
    activeLlmProvider: 'none',
    activePresetId: 'clean',
  },
  {
    id: 'work',
    name: 'Work / Enterprise',
    description: 'Enterprise-grade transcription & structured polishing.',
    activeSttProvider: 'vercel',
    activeLlmProvider: 'vercel',
    activePresetId: 'clean',
  },
  {
    id: 'offline',
    name: 'Offline / Private',
    description: '100% on-device macOS Speech + local polisher (zero cloud calls).',
    activeSttProvider: 'local',
    activeLlmProvider: 'none',
    activePresetId: 'clean',
    offlineOnly: true,
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  hotkey: 'LeftControl',
  hotkeyMode: 'toggle',
  autoPaste: true,
  copyToClipboard: true,
  soundEffects: true,
  openAtLogin: true,
  activePresetId: 'clean',
  activeSttProvider: 'groq',
  activeLlmProvider: 'none',

  // Phase 1
  language: 'auto',
  maiStyle: 'auto',
  maiDiarization: false,
  vocabulary: [],
  snippets: [],
  audioInputDeviceId: '',

  // Phase 2
  accounts: [],
  activeSttAccountId: '',
  activeLlmAccountId: '',
  autoFailover: true,
  failoverAccountIds: [],
  profiles: DEFAULT_PROFILES,
  activeProfileId: 'personal',

  // Phase 3 & 4
  compressRestAudio: true,
  liveCaptions: true,
  smartShortUtteranceSkipLlm: true,
  appMatchingEnabled: false,
  appRules: DEFAULT_APP_RULES,

  azure: {
    endpoint: '',
    apiKey: '',
    deployment: 'whisper',
    llmDeployment: 'gpt-4o',
    apiVersion: '2024-06-01'
  },
  vercel: {
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    apiKey: '',
    sttModel: 'microsoft/mai-transcribe-2.5',
    llmModel: 'openai/gpt-4o'
  },
  groq: {
    apiKey: '',
    sttModel: 'whisper-large-v3-turbo',
    llmModel: 'llama-3.3-70b-versatile'
  },
  openai: {
    apiKey: '',
    baseUrl: '',
    sttModel: 'whisper-1',
    llmModel: 'gpt-4o-mini'
  },
  gemini: {
    apiKey: '',
    model: 'gemini-2.0-flash'
  },
  anthropic: {
    apiKey: '',
    model: 'claude-3-5-haiku-20241022'
  },
  deepgram: {
    apiKey: '',
    model: 'nova-2'
  },
  openrouter: {
    apiKey: '',
    model: 'anthropic/claude-3.5-sonnet'
  },
  cloudflare: {
    accountId: '',
    apiToken: '',
    sttModel: '@cf/openai/whisper',
    llmModel: '@cf/meta/llama-3.3-70b-instruct',
    gatewayUrl: ''
  },
  custom: {
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    sttModel: 'whisper',
    llmModel: 'llama3'
  },

  presets: BUILTIN_PRESETS
};

export interface StoredUsageData {
  totalSeconds: number;
  totalDictations: number;
  totalWords: number;
  totalCharacters: number;
  totalEstimatedCostUsd?: number;
  byProvider: Record<string, ProviderUsage>;
  byAccount?: Record<string, AccountUsage>;
  lastDictationTimestamp?: number;
}

function atomicWriteFileSync(filePath: string, data: string, mode?: number): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, data, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  if (mode !== undefined) {
    try { fs.chmodSync(tmpPath, mode); } catch { /* ignore on non-POSIX */ }
  }
  fs.renameSync(tmpPath, filePath);
}

async function atomicWriteFile(filePath: string, data: string, mode?: number): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.promises.writeFile(tmpPath, data, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  if (mode !== undefined) {
    try { await fs.promises.chmod(tmpPath, mode); } catch { /* ignore on non-POSIX */ }
  }
  await fs.promises.rename(tmpPath, filePath);
}

export class AppStore {
  public readonly secrets: SecretsVault;
  private userDataDir: string;
  private configPath: string;
  private historyPath: string;
  private usagePath: string;
  private failedAudioDir: string;
  private failedAudioIndexPath: string;
  private settings: AppSettings;
  private history: DictationRecord[] = [];
  private usage: StoredUsageData;
  private failedAudios: FailedAudioRecord[] = [];
  private historyQueue: Promise<void> = Promise.resolve();
  private usageQueue: Promise<void> = Promise.resolve();

  constructor(customDataDir?: string) {
    const userData = customDataDir || getUserDataDir();
    this.userDataDir = userData;
    if (!fs.existsSync(userData)) {
      try {
        fs.mkdirSync(userData, { recursive: true });
      } catch (err) {
        console.error('Failed to create userData directory', err);
      }
    }
    this.secrets = new SecretsVault(userData);
    this.configPath = path.join(userData, 'settings.json');
    this.historyPath = path.join(userData, 'history.json');
    this.usagePath = path.join(userData, 'usage.json');
    this.failedAudioDir = path.join(userData, 'failed-audio');
    this.failedAudioIndexPath = path.join(this.failedAudioDir, 'index.json');

    this.settings = this.loadSettings();
    this.history = this.loadHistory();
    this.usage = this.loadUsage();
    this.failedAudios = this.loadFailedAudios();
  }

  private mergePresets(builtin: PromptPreset[], stored: PromptPreset[]): PromptPreset[] {
    const builtinMap = new Map(builtin.map(b => [b.id, b]));
    const result: PromptPreset[] = [];

    for (const b of builtin) {
      const existing = stored.find(s => s.id === b.id);
      if (existing) {
        if (existing.customized || existing.isBuiltIn === false) {
          // Preserve user's intentional edits to a built-in preset across restarts
          result.push({ ...b, ...existing });
        } else {
          result.push({
            ...b,
            ...existing,
            description: b.description,
            systemPrompt: b.systemPrompt,
          });
        }
      } else {
        result.push(b);
      }
    }

    for (const s of stored) {
      if (!builtinMap.has(s.id)) {
        result.push(s);
      }
    }

    return result;
  }

  private normalizeSettings(raw: Partial<AppSettings>, base: AppSettings): AppSettings {
    const merged: AppSettings = {
      ...base,
      ...raw,
      azure: { ...base.azure, ...(raw.azure || {}) },
      vercel: {
        ...base.vercel,
        ...(raw.vercel || {}),
      },
      groq: { ...base.groq, ...(raw.groq || {}) },
      openai: { ...base.openai, ...(raw.openai || {}) },
      gemini: { ...base.gemini, ...(raw.gemini || {}) },
      anthropic: { ...base.anthropic, ...(raw.anthropic || {}) },
      deepgram: { ...base.deepgram, ...(raw.deepgram || {}) },
      openrouter: { ...base.openrouter, ...(raw.openrouter || {}) },
      cloudflare: { ...base.cloudflare, ...(raw.cloudflare || {}) },
      custom: { ...base.custom, ...(raw.custom || {}) },
      presets: raw.presets ? raw.presets : base.presets,
      vocabulary: Array.isArray(raw.vocabulary) ? raw.vocabulary : base.vocabulary,
      snippets: Array.isArray(raw.snippets) ? raw.snippets : base.snippets,
      accounts: Array.isArray(raw.accounts) ? raw.accounts : base.accounts,
      failoverAccountIds: Array.isArray(raw.failoverAccountIds) ? raw.failoverAccountIds : base.failoverAccountIds,
      profiles: Array.isArray(raw.profiles) && raw.profiles.length > 0 ? raw.profiles : base.profiles,
      appRules: Array.isArray(raw.appRules) ? raw.appRules : base.appRules,
    };

    // Hydrate `hasSecret` status from Keychain vault for every account
    merged.accounts = merged.accounts.map((acc) => ({
      ...acc,
      hasSecret: this.secrets.hasSecret(`account:${acc.id}`),
    }));

    merged.vercel = {
      ...merged.vercel,
      baseUrl: normalizeVercelBaseUrl(merged.vercel.baseUrl || DEFAULT_SETTINGS.vercel.baseUrl),
    };

    // If a built-in preset is explicitly reset (`customized === false`), restore its built-in text
    if (Array.isArray(raw.presets)) {
      const builtinMap = new Map(BUILTIN_PRESETS.map(b => [b.id, b]));
      merged.presets = merged.presets.map((p) => {
        const builtin = builtinMap.get(p.id);
        if (builtin && p.customized === false) {
          return { ...builtin };
        }
        return p;
      });
    }

    return merged;
  }

  private loadSettings(): AppSettings {
    try {
      if (fs.existsSync(this.configPath)) {
        const data = fs.readFileSync(this.configPath, 'utf8');
        const parsed = JSON.parse(data);
        const migratedVercelStt =
          !parsed.vercel?.sttModel || parsed.vercel.sttModel === 'microsoft/mai-transcribe-2'
            ? DEFAULT_SETTINGS.vercel.sttModel
            : parsed.vercel.sttModel;
        const normalized = this.normalizeSettings(
          {
            ...parsed,
            vercel: {
              ...(parsed.vercel || {}),
              sttModel: migratedVercelStt,
            },
          },
          DEFAULT_SETTINGS
        );
        normalized.presets = this.mergePresets(BUILTIN_PRESETS, parsed.presets || []);
        return normalized;
      }
    } catch (e) {
      console.error('Error reading settings.json, using defaults', e);
    }
    return this.normalizeSettings({}, DEFAULT_SETTINGS);
  }

  public getSettings(): AppSettings {
    return this.settings;
  }

  public updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.settings = this.normalizeSettings(partial, this.settings);
    try {
      atomicWriteFileSync(this.configPath, JSON.stringify(this.settings, null, 2), 0o600);
    } catch (e) {
      console.error('Failed to save settings', e);
    }
    return this.settings;
  }

  private loadHistory(): DictationRecord[] {
    try {
      if (fs.existsSync(this.historyPath)) {
        const data = fs.readFileSync(this.historyPath, 'utf8');
        const parsed = JSON.parse(data);
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (e) {
      console.error('Error loading history.json', e);
    }
    return [];
  }

  private loadUsage(): StoredUsageData {
    try {
      if (fs.existsSync(this.usagePath)) {
        const data = fs.readFileSync(this.usagePath, 'utf8');
        const parsed = JSON.parse(data);
        if (parsed && typeof parsed === 'object') {
          return {
            totalSeconds: Number(parsed.totalSeconds) || 0,
            totalDictations: Number(parsed.totalDictations) || 0,
            totalWords: Number(parsed.totalWords) || 0,
            totalCharacters: Number(parsed.totalCharacters) || 0,
            totalEstimatedCostUsd: Number(parsed.totalEstimatedCostUsd) || 0,
            byProvider: parsed.byProvider && typeof parsed.byProvider === 'object' ? parsed.byProvider : {},
            byAccount: parsed.byAccount && typeof parsed.byAccount === 'object' ? parsed.byAccount : {},
            lastDictationTimestamp: parsed.lastDictationTimestamp,
          };
        }
      }
    } catch (e) {
      console.error('Error loading usage.json', e);
    }

    // Initialize/backfill from existing history if usage.json does not exist yet
    const initialUsage: StoredUsageData = {
      totalSeconds: 0,
      totalDictations: 0,
      totalWords: 0,
      totalCharacters: 0,
      byProvider: {},
    };

    for (const item of this.history) {
      const dur = item.durationSeconds || 0;
      const words = item.wordCount || 0;
      const chars = item.charCount || 0;
      initialUsage.totalSeconds += dur;
      initialUsage.totalDictations += 1;
      initialUsage.totalWords += words;
      initialUsage.totalCharacters += chars;

      const prov = item.sttProvider || 'other';
      if (!initialUsage.byProvider[prov]) {
        initialUsage.byProvider[prov] = { seconds: 0, dictations: 0, words: 0 };
      }
      initialUsage.byProvider[prov].seconds += dur;
      initialUsage.byProvider[prov].dictations += 1;
      initialUsage.byProvider[prov].words += words;

      if (!initialUsage.lastDictationTimestamp || item.timestamp > initialUsage.lastDictationTimestamp) {
        initialUsage.lastDictationTimestamp = item.timestamp;
      }
    }

    this.saveUsage(initialUsage);
    return initialUsage;
  }

  private enqueueWrite(kind: 'history' | 'usage', filePath: string, payload: string): void {
    const write = () => atomicWriteFile(filePath, payload).then(() => undefined, (err) => {
      console.error(`Failed to save ${filePath}`, err);
    });
    if (kind === 'history') {
      this.historyQueue = this.historyQueue.then(write, write);
    } else {
      this.usageQueue = this.usageQueue.then(write, write);
    }
  }

  public flushSync(): void {
    try {
      atomicWriteFileSync(this.historyPath, JSON.stringify(this.history));
    } catch (e) {
      console.error('Failed to flush history on shutdown', e);
    }
    try {
      atomicWriteFileSync(this.usagePath, JSON.stringify(this.usage));
    } catch (e) {
      console.error('Failed to flush usage on shutdown', e);
    }
  }

  public async flush(): Promise<void> {
    await Promise.allSettled([this.historyQueue, this.usageQueue]);
  }

  private saveUsage(data: StoredUsageData = this.usage): void {
    this.enqueueWrite('usage', this.usagePath, JSON.stringify(data));
  }

  public getHistory(): DictationRecord[] {
    return this.history;
  }

  public addHistoryRecord(record: DictationRecord): void {
    // Keep up to 200 most recent records
    this.history.unshift(record);
    if (this.history.length > 200) {
      this.history = this.history.slice(0, 200);
    }
    this.enqueueWrite('history', this.historyPath, JSON.stringify(this.history));

    // Increment cumulative usage statistics
    const dur = record.durationSeconds || 0;
    const words = record.wordCount || 0;
    const chars = record.charCount || 0;

    this.usage.totalSeconds = (this.usage.totalSeconds || 0) + dur;
    this.usage.totalDictations = (this.usage.totalDictations || 0) + 1;
    this.usage.totalWords = (this.usage.totalWords || 0) + words;
    this.usage.totalCharacters = (this.usage.totalCharacters || 0) + chars;
    this.usage.lastDictationTimestamp = record.timestamp;

    if (!this.usage.byProvider) {
      this.usage.byProvider = {};
    }
    const prov = record.sttProvider || 'other';
    const latency = record.timings?.totalMs || 0;
    const cost = record.estimatedCostUsd || 0;

    this.usage.totalEstimatedCostUsd =
      Math.round(((this.usage.totalEstimatedCostUsd || 0) + cost) * 100000) / 100000;

    if (!this.usage.byProvider[prov]) {
      this.usage.byProvider[prov] = { seconds: 0, dictations: 0, words: 0, totalLatencyMs: 0, estimatedCostUsd: 0 };
    }
    this.usage.byProvider[prov].seconds += dur;
    this.usage.byProvider[prov].dictations += 1;
    this.usage.byProvider[prov].words += words;
    this.usage.byProvider[prov].totalLatencyMs = (this.usage.byProvider[prov].totalLatencyMs || 0) + latency;
    this.usage.byProvider[prov].estimatedCostUsd =
      Math.round(((this.usage.byProvider[prov].estimatedCostUsd || 0) + cost) * 100000) / 100000;

    if (!this.usage.byAccount) {
      this.usage.byAccount = {};
    }
    const acctKey = record.accountId || `default:${prov}`;
    const acctLabel = record.accountLabel || `${prov.toUpperCase()} (Default)`;
    if (!this.usage.byAccount[acctKey]) {
      this.usage.byAccount[acctKey] = {
        label: acctLabel,
        provider: prov,
        seconds: 0,
        dictations: 0,
        words: 0,
        totalLatencyMs: 0,
        avgLatencyMs: 0,
        estimatedCostUsd: 0,
      };
    }
    const acct = this.usage.byAccount[acctKey];
    acct.label = acctLabel;
    acct.seconds += dur;
    acct.dictations += 1;
    acct.words += words;
    acct.totalLatencyMs = (acct.totalLatencyMs || 0) + latency;
    acct.avgLatencyMs = acct.dictations > 0 ? Math.round((acct.totalLatencyMs || 0) / acct.dictations) : 0;
    acct.estimatedCostUsd = Math.round(((acct.estimatedCostUsd || 0) + cost) * 100000) / 100000;

    this.saveUsage();
  }

  public getUsageStats(): UsageStats {
    const totalSeconds = this.usage.totalSeconds || 0;
    const totalWords = this.usage.totalWords || 0;
    const typingMinutes = totalWords / 40;
    const speakingMinutes = totalSeconds / 60;
    const estimatedTypingMinutesSaved = Math.max(0, Math.round((typingMinutes - speakingMinutes) * 10) / 10);

    return {
      totalSeconds,
      totalMinutes: Math.round((totalSeconds / 60) * 10) / 10,
      totalHours: Math.round((totalSeconds / 3600) * 100) / 100,
      totalDictations: this.usage.totalDictations || 0,
      totalWords,
      totalCharacters: this.usage.totalCharacters || 0,
      estimatedTypingMinutesSaved,
      totalEstimatedCostUsd: this.usage.totalEstimatedCostUsd || 0,
      byProvider: this.usage.byProvider || {},
      byAccount: this.usage.byAccount || {},
      lastDictationTimestamp: this.usage.lastDictationTimestamp,
    };
  }

  public resetUsageStats(): UsageStats {
    this.usage = {
      totalSeconds: 0,
      totalDictations: 0,
      totalWords: 0,
      totalCharacters: 0,
      totalEstimatedCostUsd: 0,
      byProvider: {},
      byAccount: {},
    };
    this.saveUsage();
    return this.getUsageStats();
  }

  // --- Multi-Account Keychain Management ---

  public upsertAccount(account: ProviderAccount, secret?: string): AppSettings {
    const id = account.id || `acct_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (secret !== undefined && secret.trim()) {
      this.secrets.setSecret(`account:${id}`, secret.trim());
    }
    const cleanAccount: ProviderAccount = {
      ...account,
      id,
      hasSecret: this.secrets.hasSecret(`account:${id}`),
    };
    const existing = this.settings.accounts.find((a) => a.id === id);
    const nextAccounts = existing
      ? this.settings.accounts.map((a) => (a.id === id ? cleanAccount : a))
      : [...this.settings.accounts, cleanAccount];
    return this.updateSettings({ accounts: nextAccounts });
  }

  public deleteAccount(id: string): AppSettings {
    this.secrets.deleteSecret(`account:${id}`);
    const nextAccounts = this.settings.accounts.filter((a) => a.id !== id);
    const nextFailover = this.settings.failoverAccountIds.filter((fid) => fid !== id);
    return this.updateSettings({
      accounts: nextAccounts,
      failoverAccountIds: nextFailover,
      activeSttAccountId: this.settings.activeSttAccountId === id ? '' : this.settings.activeSttAccountId,
      activeLlmAccountId: this.settings.activeLlmAccountId === id ? '' : this.settings.activeLlmAccountId,
    });
  }

  public getAccountSecret(id: string): string {
    return this.secrets.getSecret(`account:${id}`);
  }

  // --- Workspace Profiles ---

  public applyProfile(profileId: string): AppSettings {
    const profile = this.settings.profiles.find((p) => p.id === profileId);
    if (!profile) return this.settings;
    return this.updateSettings({
      activeProfileId: profile.id,
      activeSttProvider: profile.offlineOnly ? 'local' : profile.activeSttProvider,
      activeLlmProvider: profile.offlineOnly ? 'none' : profile.activeLlmProvider,
      activePresetId: profile.activePresetId || this.settings.activePresetId,
      activeSttAccountId: profile.offlineOnly ? '' : (profile.activeSttAccountId ?? ''),
      activeLlmAccountId: profile.offlineOnly ? '' : (profile.activeLlmAccountId ?? ''),
    });
  }

  // --- Failed-Audio Recovery Queue ("Never Lose a Dictation") ---

  private loadFailedAudios(): FailedAudioRecord[] {
    try {
      if (!fs.existsSync(this.failedAudioIndexPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.failedAudioIndexPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const valid: FailedAudioRecord[] = [];
      for (const item of parsed as FailedAudioRecord[]) {
        if (item.timestamp >= cutoff && item.filePath && fs.existsSync(item.filePath)) {
          valid.push(item);
        } else if (item.filePath && fs.existsSync(item.filePath)) {
          try { fs.unlinkSync(item.filePath); } catch { /* ignore */ }
        }
      }
      return valid.slice(0, 5);
    } catch {
      return [];
    }
  }

  private persistFailedAudios(): void {
    try {
      if (!fs.existsSync(this.failedAudioDir)) {
        fs.mkdirSync(this.failedAudioDir, { recursive: true });
      }
      atomicWriteFileSync(this.failedAudioIndexPath, JSON.stringify(this.failedAudios, null, 2));
    } catch (err) {
      console.error('Failed to persist failed-audio index:', err);
    }
  }

  public saveFailedAudio(
    audioBuffer: Buffer,
    meta: { durationSeconds: number; mimeType: string; error: string; provider: string; targetApp?: string }
  ): FailedAudioRecord {
    if (!fs.existsSync(this.failedAudioDir)) {
      fs.mkdirSync(this.failedAudioDir, { recursive: true });
    }
    const id = `fail_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const ext = meta.mimeType.includes('webm') ? 'webm' : meta.mimeType.includes('ogg') ? 'ogg' : 'wav';
    const filePath = path.join(this.failedAudioDir, `${id}.${ext}`);
    fs.writeFileSync(filePath, audioBuffer);

    const record: FailedAudioRecord = {
      id,
      timestamp: Date.now(),
      durationSeconds: Math.max(1, Math.round(meta.durationSeconds)),
      mimeType: meta.mimeType,
      filePath,
      error: meta.error,
      provider: meta.provider,
      targetApp: meta.targetApp,
    };

    this.failedAudios.unshift(record);
    // Keep at most 5 failed audio recordings on disk
    while (this.failedAudios.length > 5) {
      const removed = this.failedAudios.pop();
      if (removed?.filePath && fs.existsSync(removed.filePath)) {
        try { fs.unlinkSync(removed.filePath); } catch { /* ignore */ }
      }
    }
    this.persistFailedAudios();
    return record;
  }

  public getFailedAudios(): FailedAudioRecord[] {
    return this.failedAudios.filter((r) => fs.existsSync(r.filePath));
  }

  public readFailedAudioBuffer(id: string): { record: FailedAudioRecord; buffer: Buffer } | null {
    const record = this.failedAudios.find((r) => r.id === id);
    if (!record || !fs.existsSync(record.filePath)) return null;
    return { record, buffer: fs.readFileSync(record.filePath) };
  }

  public removeFailedAudio(id: string): void {
    const target = this.failedAudios.find((r) => r.id === id);
    if (target?.filePath && fs.existsSync(target.filePath)) {
      try { fs.unlinkSync(target.filePath); } catch { /* ignore */ }
    }
    this.failedAudios = this.failedAudios.filter((r) => r.id !== id);
    this.persistFailedAudios();
  }

  public clearHistory(): void {
    this.history = [];
    this.enqueueWrite('history', this.historyPath, '[]');
  }

  public deleteHistoryRecord(id: string): void {
    this.history = this.history.filter(item => item.id !== id);
    this.enqueueWrite('history', this.historyPath, JSON.stringify(this.history));
  }
}

