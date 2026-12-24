import { normalizeVercelBaseUrl } from '../store';

export interface FetchTimeoutOptions {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  options: FetchTimeoutOptions = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxRetries = Math.max(0, options.retries ?? 0);
  const baseDelayMs = options.retryDelayMs ?? 350;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (attempt < maxRetries && RETRYABLE_STATUSES.has(response.status)) {
        // Drain body before retrying to free underlying socket
        try { await response.text(); } catch { /* ignore */ }
        const retryAfterHeader = response.headers.get('retry-after');
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.min(2000, Math.max(100, retryAfterSec * 1000))
          : baseDelayMs * (attempt + 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      return response;
    } catch (err: any) {
      clearTimeout(timer);
      const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
      lastError = isAbort
        ? new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`)
        : err;

      if (attempt < maxRetries && !isAbort) {
        await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

export function cleanErrorSnippet(raw: string, maxLen: number = 220): string {
  const collapsed = (raw || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return 'Unknown error';
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen) + '...' : collapsed;
}

export function audioExtensionForMime(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('flac')) return 'flac';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  return 'webm';
}

export interface ParsedWavPcm {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  pcm: Buffer;
}

/**
 * Parses any valid RIFF/WAVE container (including files with LIST/JUNK/INFO chunks
 * before `data`) and returns its PCM payload and format metadata.
 */
export function extractWavPcm(audioBuffer: Buffer): ParsedWavPcm | null {
  if (!audioBuffer || audioBuffer.length < 44) return null;
  if (audioBuffer.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (audioBuffer.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let pcm: Buffer | null = null;

  while (offset + 8 <= audioBuffer.length) {
    const chunkId = audioBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = audioBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(audioBuffer.length, dataStart + chunkSize);

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= audioBuffer.length) {
      audioFormat = audioBuffer.readUInt16LE(dataStart);
      channels = audioBuffer.readUInt16LE(dataStart + 2);
      sampleRate = audioBuffer.readUInt32LE(dataStart + 4) || 16000;
      bitsPerSample = audioBuffer.readUInt16LE(dataStart + 14) || 16;
    } else if (chunkId === 'data') {
      pcm = audioBuffer.subarray(dataStart, dataEnd);
      break;
    }

    // RIFF chunks are word-aligned (padded to even byte boundary)
    const paddedSize = chunkSize + (chunkSize % 2);
    if (paddedSize <= 0 && chunkSize === 0 && chunkId !== 'data') {
      offset = dataStart;
    } else {
      offset = dataStart + paddedSize;
    }
  }

  // Only linear PCM (format 1), 16-bit mono is directly streamable over raw PCM WS
  if (!pcm || pcm.length === 0 || audioFormat !== 1 || bitsPerSample !== 16 || channels !== 1) {
    return null;
  }

  return { sampleRate, channels, bitsPerSample, pcm };
}

/**
 * Derives Vercel AI Gateway REST & WebSocket v4 transcription URLs from the configured baseUrl.
 */
export function deriveVercelTranscriptionUrls(baseUrl?: string): { restUrl: string; wsUrl: string } {
  const normalized = normalizeVercelBaseUrl(baseUrl);
  try {
    const parsed = new URL(normalized);
    const origin = parsed.origin;
    const wsProtocol = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
    return {
      restUrl: `${origin}/v4/ai/transcription-model`,
      wsUrl: `${wsProtocol}//${parsed.host}/v4/ai/transcription-model`,
    };
  } catch {
    return {
      restUrl: 'https://ai-gateway.vercel.sh/v4/ai/transcription-model',
      wsUrl: 'wss://ai-gateway.vercel.sh/v4/ai/transcription-model',
    };
  }
}

/**
 * Builds the correct Cloudflare Workers AI or Cloudflare AI Gateway URL.
 * Direct API:   https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/{model}
 * AI Gateway:   https://gateway.ai.cloudflare.com/v1/{accountId}/{gatewayId}/workers-ai/{model}
 * (Note: AI Gateway Workers AI routes do NOT include `/run/`.)
 */
export function buildCloudflareAiUrl(accountId: string, model: string, gatewayUrl?: string): string {
  const cleanAccount = accountId.trim();
  const cleanModel = model.trim().replace(/^\/+/, '');
  const cleanGw = (gatewayUrl || '').trim().replace(/\/+$/, '');

  if (cleanGw) {
    if (cleanGw.includes('/workers-ai')) {
      return `${cleanGw.replace(/\/run$/, '')}/${cleanModel}`;
    }
    return `${cleanGw}/workers-ai/${cleanModel}`;
  }

  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccount)}/ai/run/${cleanModel}`;
}

/**
 * Extracts visible text from OpenAI-compatible message content (string or content-part array).
 */
export function extractChatMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

/**
 * Extracts non-thought text parts from a Google Gemini generateContent response.
 */
export function extractGeminiResponseText(data: any): { text: string; blockReason?: string } {
  const blockReason = data?.promptFeedback?.blockReason;
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts;
  if (Array.isArray(parts)) {
    const visible = parts
      .filter((p: any) => !p?.thought && typeof p?.text === 'string')
      .map((p: any) => p.text)
      .join('')
      .trim();
    if (visible) return { text: visible };
  }
  const finishReason = candidate?.finishReason;
  if (blockReason || (finishReason && ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST'].includes(finishReason))) {
    return { text: '', blockReason: blockReason || finishReason };
  }
  return { text: '' };
}

/**
 * Cleans reasoning artifacts (<think>...</think>) and accidental outer quote wrapping from LLM responses.
 */
export function sanitizeLlmOutput(output: string, rawTranscript: string): string {
  let cleaned = (output || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned) return '';

  // Unwrap accidental surrounding quotes if the speaker's raw transcript wasn't quoted
  const rawTrimmed = (rawTranscript || '').trim();
  const rawWasQuoted =
    (rawTrimmed.startsWith('"') && rawTrimmed.endsWith('"')) ||
    (rawTrimmed.startsWith('“') && rawTrimmed.endsWith('”'));
  if (
    !rawWasQuoted &&
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.indexOf('"', 1) === cleaned.length - 1) ||
      (cleaned.startsWith('“') && cleaned.endsWith('”') && cleaned.indexOf('”', 1) === cleaned.length - 1))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  return cleaned;
}
