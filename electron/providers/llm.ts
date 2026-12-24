import { AppSettings, LLMProviderId, PromptPreset } from './types';
import { normalizeVercelBaseUrl } from '../store';
import { gatewayApiKey } from '../env';
import {
  fetchWithTimeout,
  cleanErrorSnippet,
  buildCloudflareAiUrl,
  extractChatMessageText,
  extractGeminiResponseText,
  sanitizeLlmOutput,
} from './http';

export interface LLMResult {
  text: string;
  provider: LLMProviderId;
  model: string;
}

export function llmProviderConfigured(settings: AppSettings): boolean {
  switch (settings.activeLlmProvider) {
    case 'none':
      return true;
    case 'azure':
      return Boolean(settings.azure.endpoint.trim() && settings.azure.apiKey.trim());
    case 'vercel':
      return Boolean(gatewayApiKey(settings.vercel.apiKey));
    case 'groq':
      return Boolean(settings.groq.apiKey.trim());
    case 'openai':
      return Boolean(settings.openai.apiKey.trim());
    case 'anthropic':
      return Boolean(settings.anthropic.apiKey.trim());
    case 'gemini':
      return Boolean(settings.gemini.apiKey.trim());
    case 'openrouter':
      return Boolean(settings.openrouter.apiKey.trim());
    case 'cloudflare':
      return Boolean(settings.cloudflare.accountId.trim() && settings.cloudflare.apiToken.trim());
    case 'custom':
      return Boolean(settings.custom.baseUrl.trim());
    default:
      return false;
  }
}

export async function processWithLLM(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const provider = settings.activeLlmProvider;

  // If LLM provider is 'none' or preset has no systemPrompt, return raw transcript
  if (provider === 'none' || !preset.systemPrompt || preset.id === 'raw') {
    return {
      text: rawTranscript,
      provider: 'none',
      model: 'raw',
    };
  }

  switch (provider) {
    case 'azure':
      return await processWithAzure(rawTranscript, preset, settings);
    case 'vercel':
      return await processWithVercel(rawTranscript, preset, settings);
    case 'groq':
      return await processWithGroq(rawTranscript, preset, settings);
    case 'openai':
      return await processWithOpenAI(rawTranscript, preset, settings);
    case 'anthropic':
      return await processWithAnthropic(rawTranscript, preset, settings);
    case 'gemini':
      return await processWithGemini(rawTranscript, preset, settings);
    case 'openrouter':
      return await processWithOpenRouter(rawTranscript, preset, settings);
    case 'cloudflare':
      return await processWithCloudflare(rawTranscript, preset, settings);
    case 'custom':
      return await processWithCustom(rawTranscript, preset, settings);
    default:
      return {
        text: rawTranscript,
        provider: 'none',
        model: 'raw',
      };
  }
}

// 1. Azure OpenAI Chat Completions
async function processWithAzure(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const endpoint = settings.azure.endpoint.trim();
  const apiKey = settings.azure.apiKey.trim();
  const deployment = (settings.azure.llmDeployment || 'gpt-4o').trim();
  const apiVersion = (settings.azure.apiVersion || '2024-06-01').trim();
  if (!endpoint || !apiKey) {
    throw new Error('Azure endpoint and API Key are required in Settings.');
  }

  const cleanEndpoint = endpoint.replace(/\/+$/, '');
  const url = `${cleanEndpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Azure LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'azure', model: deployment };
}

// 2. Vercel AI Gateway Chat Completions
async function processWithVercel(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = gatewayApiKey(settings.vercel.apiKey);
  const model = (settings.vercel.llmModel || 'openai/gpt-4o').trim();
  if (!apiKey) {
    throw new Error('Vercel Gateway API Key is required in Settings or .env (AI_GATEWAY_API_KEY).');
  }

  const cleanBase = normalizeVercelBaseUrl(settings.vercel.baseUrl);
  const url = `${cleanBase}/chat/completions`;

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.2,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Vercel Gateway LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'vercel', model };
}

// 3. Groq Llama 3.3 (Instant LLM Post-Processing)
async function processWithGroq(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = settings.groq.apiKey.trim();
  const model = (settings.groq.llmModel || 'llama-3.3-70b-versatile').trim();
  if (!apiKey) {
    throw new Error('Groq API Key is required in Settings.');
  }

  const url = 'https://api.groq.com/openai/v1/chat/completions';

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Groq LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'groq', model };
}

// 4. OpenAI Chat Completions
async function processWithOpenAI(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = settings.openai.apiKey.trim();
  const baseUrl = (settings.openai.baseUrl || '').trim();
  const model = (settings.openai.llmModel || 'gpt-4o-mini').trim();
  if (!apiKey) {
    throw new Error('OpenAI API Key is required in Settings.');
  }

  const cleanBase = baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://api.openai.com/v1';
  const url = `${cleanBase}/chat/completions`;

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'openai', model };
}

// 5. Anthropic Claude
async function processWithAnthropic(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = settings.anthropic.apiKey.trim();
  const claudeModel = (settings.anthropic.model || 'claude-3-5-haiku-20241022').trim();
  if (!apiKey) {
    throw new Error('Anthropic API Key is required in Settings.');
  }

  const url = 'https://api.anthropic.com/v1/messages';

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: claudeModel,
        max_tokens: 4096,
        system: preset.systemPrompt,
        messages: [{ role: 'user', content: rawTranscript }],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Anthropic Claude error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const textBlocks = Array.isArray(data?.content)
    ? data.content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('')
    : '';
  const text = sanitizeLlmOutput(textBlocks, rawTranscript) || rawTranscript;

  return { text, provider: 'anthropic', model: claudeModel };
}

// 6. Google Gemini Text
async function processWithGemini(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = settings.gemini.apiKey.trim();
  const geminiModel = (settings.gemini.model || 'gemini-2.0-flash').trim();
  if (!apiKey) {
    throw new Error('Google Gemini API Key is required in Settings.');
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;

  const payload = {
    system_instruction: {
      parts: [{ text: preset.systemPrompt }],
    },
    contents: [
      {
        parts: [{ text: rawTranscript }],
      },
    ],
    generationConfig: {
      temperature: 0.3,
    },
  };

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractGeminiResponseText(data);
  if (extracted.blockReason && !extracted.text) {
    throw new Error(`Gemini blocked response (${extracted.blockReason})`);
  }
  const text = sanitizeLlmOutput(extracted.text, rawTranscript) || rawTranscript;

  return { text, provider: 'gemini', model: geminiModel };
}

// 7. OpenRouter
async function processWithOpenRouter(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const apiKey = settings.openrouter.apiKey.trim();
  const openRouterModel = (settings.openrouter.model || 'anthropic/claude-3.5-sonnet').trim();
  if (!apiKey) {
    throw new Error('OpenRouter API Key is required in Settings.');
  }

  const url = 'https://openrouter.ai/api/v1/chat/completions';

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://github.com/Yz613/open-handy',
        'X-Title': 'OpenHandy',
      },
      body: JSON.stringify({
        model: openRouterModel,
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'openrouter', model: openRouterModel };
}

// 8. Custom OpenAI-Compatible LLM
async function processWithCustom(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const baseUrl = settings.custom.baseUrl.trim();
  const apiKey = settings.custom.apiKey.trim();
  const model = (settings.custom.llmModel || 'llama3').trim();
  const customHeaders = settings.custom.customHeaders;
  if (!baseUrl) {
    throw new Error('Custom Provider Base URL is required in Settings.');
  }

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const url = `${cleanBase}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(customHeaders || {}),
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Custom LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  const extracted = extractChatMessageText(data?.choices?.[0]?.message?.content);
  const text = sanitizeLlmOutput(extracted, rawTranscript) || rawTranscript;

  return { text, provider: 'custom', model };
}

// 9. Cloudflare Workers AI LLM (e.g. Llama 3.3, Mistral)
async function processWithCloudflare(
  rawTranscript: string,
  preset: PromptPreset,
  settings: AppSettings
): Promise<LLMResult> {
  const accountId = settings.cloudflare.accountId.trim();
  const apiToken = settings.cloudflare.apiToken.trim();
  const model = (settings.cloudflare.llmModel || '@cf/meta/llama-3.3-70b-instruct').trim();
  const gatewayUrl = settings.cloudflare.gatewayUrl;
  if (!accountId || !apiToken) {
    throw new Error('Cloudflare Account ID and API Token are required in Settings.');
  }

  const url = buildCloudflareAiUrl(accountId, model, gatewayUrl);

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: preset.systemPrompt },
          { role: 'user', content: rawTranscript },
        ],
        temperature: 0.3,
      }),
    },
    { timeoutMs: 25_000, retries: 1 }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Cloudflare LLM error (${response.status}): ${cleanErrorSnippet(errorText)}`);
  }

  const data = (await response.json()) as any;
  if (data.success === false && data.errors && data.errors.length > 0) {
    const errMsg = data.errors.map((e: any) => e.message || JSON.stringify(e)).join(', ');
    throw new Error(`Cloudflare error: ${cleanErrorSnippet(errMsg)}`);
  }

  // Cloudflare Workers AI returns { result: { response: "..." } }
  const rawResponse = typeof data?.result?.response === 'string' ? data.result.response : '';
  const text = sanitizeLlmOutput(rawResponse, rawTranscript) || rawTranscript;
  return {
    text,
    provider: 'cloudflare',
    model,
  };
}
