export interface Env {
  AI: {
    run(model: string, input: Record<string, unknown>): Promise<any>;
  };
  /** Optional Bearer token set via `wrangler secret put WORKER_AUTH_TOKEN` to protect this endpoint. */
  WORKER_AUTH_TOKEN?: string;
}

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB safety limit within Workers memory bounds

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonResponse(payload: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

async function verifyBearerToken(request: Request, expectedToken: string): Promise<boolean> {
  const auth = request.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const provided = auth.slice(7).trim();
  if (!provided) return false;

  // Constant-time comparison via SHA-256 digests so secret length is not leaked
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedToken)),
  ]);
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  if (typeof (crypto.subtle as any).timingSafeEqual === 'function') {
    return (crypto.subtle as any).timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function extractAudioPayload(request: Request): Promise<{ bytes: Uint8Array; modelFromForm?: string }> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (!file) {
      throw new Error('No audio file provided');
    }
    if (file.size > MAX_AUDIO_BYTES) {
      throw new Error('Audio payload exceeds 25 MB limit');
    }
    const modelField = formData.get('model');
    const arrayBuffer = await file.arrayBuffer();
    return {
      bytes: new Uint8Array(arrayBuffer),
      modelFromForm: typeof modelField === 'string' && modelField.trim() ? modelField.trim() : undefined,
    };
  }

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > MAX_AUDIO_BYTES) {
    throw new Error('Audio payload exceeds 25 MB limit');
  }
  const arrayBuffer = await request.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_AUDIO_BYTES) {
    throw new Error('Audio payload exceeds 25 MB limit');
  }
  return { bytes: new Uint8Array(arrayBuffer) };
}

function resolveWhisperModel(requested?: string): string {
  if (!requested || requested === 'whisper' || requested === 'whisper-1') {
    return '@cf/openai/whisper';
  }
  return requested;
}

function resolveLlmModel(requested?: string): string {
  if (!requested || requested === 'llama3') {
    return '@cf/meta/llama-3.3-70b-instruct';
  }
  return requested;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    // Health check (unauthenticated)
    if (pathname === '/' || pathname === '/health') {
      return jsonResponse({
        status: 'ok',
        service: 'OpenHandy Cloudflare Workers AI Endpoint',
        version: '1.1.0',
        models: {
          stt: '@cf/openai/whisper',
          llm: '@cf/meta/llama-3.3-70b-instruct',
        },
        endpoints: [
          '/transcribe',
          '/process',
          '/v1/models',
          '/v1/audio/transcriptions',
          '/v1/chat/completions',
        ],
      });
    }

    // Enforce Bearer token when WORKER_AUTH_TOKEN secret is configured
    if (env.WORKER_AUTH_TOKEN) {
      const authorized = await verifyBearerToken(request, env.WORKER_AUTH_TOKEN);
      if (!authorized) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
    }

    // OpenAI-compatible /models route for Custom Provider "Test Connection"
    if ((pathname === '/models' || pathname === '/v1/models') && request.method === 'GET') {
      return jsonResponse({
        object: 'list',
        data: [
          { id: '@cf/openai/whisper', object: 'model' },
          { id: '@cf/openai/whisper-large-v3-turbo', object: 'model' },
          { id: '@cf/meta/llama-3.3-70b-instruct', object: 'model' },
        ],
      });
    }

    // 1. Audio Transcription (STT) — supports /transcribe, /audio/transcriptions, /v1/audio/transcriptions
    if (
      (pathname === '/transcribe' || pathname === '/audio/transcriptions' || pathname === '/v1/audio/transcriptions') &&
      request.method === 'POST'
    ) {
      try {
        const { bytes, modelFromForm } = await extractAudioPayload(request);
        if (bytes.byteLength === 0) {
          return jsonResponse({ error: 'Empty audio payload' }, 400);
        }

        const model = resolveWhisperModel(url.searchParams.get('model') || modelFromForm);
        const input = model.toLowerCase().includes('turbo')
          ? { audio: uint8ToBase64(bytes) }
          : { audio: Array.from(bytes) };

        const response = await env.AI.run(model, input);
        return jsonResponse({
          text: response?.text || '',
          vtt: response?.vtt || '',
          word_count: response?.word_count || 0,
        });
      } catch (err: any) {
        const message = err instanceof Error ? err.message : 'Transcription error';
        console.error(JSON.stringify({ level: 'error', route: pathname, message }));
        const status = message.includes('exceeds') || message.includes('No audio') ? 400 : 500;
        return jsonResponse({ error: message }, status);
      }
    }

    // 2. LLM Post-Processing — legacy /process route
    if (pathname === '/process' && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          text?: string;
          systemPrompt?: string;
          model?: string;
        };

        if (!body.text) {
          return jsonResponse({ error: 'Missing text in request body' }, 400);
        }

        const model = resolveLlmModel(body.model);
        const messages: { role: string; content: string }[] = [];
        if (body.systemPrompt) {
          messages.push({ role: 'system', content: body.systemPrompt });
        }
        messages.push({ role: 'user', content: body.text });

        const response = await env.AI.run(model, {
          messages,
          temperature: 0.3,
        });

        return jsonResponse({
          text: response?.response || body.text,
        });
      } catch (err: any) {
        const message = err instanceof Error ? err.message : 'LLM error';
        console.error(JSON.stringify({ level: 'error', route: pathname, message }));
        return jsonResponse({ error: message }, 500);
      }
    }

    // 3. OpenAI-compatible Chat Completions — /chat/completions and /v1/chat/completions
    if ((pathname === '/chat/completions' || pathname === '/v1/chat/completions') && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          model?: string;
          messages?: Array<{ role: string; content: string }>;
          temperature?: number;
        };

        if (!Array.isArray(body.messages) || body.messages.length === 0) {
          return jsonResponse({ error: 'Missing messages array in request body' }, 400);
        }

        const model = resolveLlmModel(body.model);
        const response = await env.AI.run(model, {
          messages: body.messages,
          temperature: typeof body.temperature === 'number' ? body.temperature : 0.3,
        });

        const content = response?.response || '';
        return jsonResponse({
          id: `chatcmpl-${crypto.randomUUID()}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
        });
      } catch (err: any) {
        const message = err instanceof Error ? err.message : 'LLM error';
        console.error(JSON.stringify({ level: 'error', route: pathname, message }));
        return jsonResponse({ error: message }, 500);
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },
};
