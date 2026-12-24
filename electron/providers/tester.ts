import { AppSettings } from './types';
import { normalizeVercelBaseUrl } from '../store';
import { gatewayApiKey } from '../env';
import { fetchWithTimeout, cleanErrorSnippet } from './http';

export interface TestResult {
  success: boolean;
  message: string;
}

export async function testProviderConnection(
  provider: string,
  settings: AppSettings
): Promise<TestResult> {
  try {
    switch (provider) {
      case 'azure': {
        const endpoint = settings.azure.endpoint.trim();
        const apiKey = settings.azure.apiKey.trim();
        const deployment = (settings.azure.deployment || 'whisper').trim();
        const llmDeployment = (settings.azure.llmDeployment || deployment).trim();
        const apiVersion = (settings.azure.apiVersion || '2024-06-01').trim();
        if (!endpoint || !apiKey) {
          return { success: false, message: 'Azure Endpoint and API Key are required.' };
        }
        const cleanEndpoint = endpoint.replace(/\/+$/, '');
        const url = `${cleanEndpoint}/openai/deployments?api-version=${encodeURIComponent(apiVersion)}`;
        const res = await fetchWithTimeout(
          url,
          {
            method: 'GET',
            headers: { 'api-key': apiKey },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to Azure OpenAI successfully!' };
        }
        if (res.status === 401 || res.status === 403) {
          return { success: false, message: `Authentication failed (${res.status}). Check your API Key.` };
        }
        const chatUrl = `${cleanEndpoint}/openai/deployments/${encodeURIComponent(llmDeployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
        const chatRes = await fetchWithTimeout(
          chatUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
            body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
          },
          { timeoutMs: 12_000 }
        );
        if (chatRes.ok) {
          return { success: true, message: 'Connected to Azure OpenAI successfully!' };
        }
        const text = await chatRes.text();
        return { success: false, message: `Azure test returned ${chatRes.status}: ${cleanErrorSnippet(text, 140)}` };
      }

      case 'vercel': {
        const apiKey = gatewayApiKey(settings.vercel.apiKey);
        if (!apiKey) {
          return { success: false, message: 'Vercel API Key is required (Settings or AI_GATEWAY_API_KEY in .env).' };
        }
        const cleanBase = normalizeVercelBaseUrl(settings.vercel.baseUrl);
        // Try lightweight /models first (no token spend), falling back to chat ping if needed
        const modelsRes = await fetchWithTimeout(
          `${cleanBase}/models`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
          },
          { timeoutMs: 12_000 }
        );
        if (modelsRes.ok) {
          const source = settings.vercel.apiKey.trim() ? '' : ' (via .env AI_GATEWAY_API_KEY)';
          return { success: true, message: `Connected to Vercel AI Gateway${source}!` };
        }
        if (modelsRes.status === 401 || modelsRes.status === 403) {
          const text = await modelsRes.text();
          return { success: false, message: `Vercel auth failed (${modelsRes.status}): ${cleanErrorSnippet(text, 120)}` };
        }
        const res = await fetchWithTimeout(
          `${cleanBase}/chat/completions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: (settings.vercel.llmModel || 'openai/gpt-4o-mini').trim(),
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
            }),
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          const source = settings.vercel.apiKey.trim() ? '' : ' (via .env AI_GATEWAY_API_KEY)';
          return { success: true, message: `Connected to Vercel AI Gateway${source}!` };
        }
        const text = await res.text();
        return { success: false, message: `Vercel Gateway returned ${res.status}: ${cleanErrorSnippet(text, 140)}` };
      }

      case 'groq': {
        const apiKey = settings.groq.apiKey.trim();
        if (!apiKey) {
          return { success: false, message: 'Groq API Key is required.' };
        }
        const res = await fetchWithTimeout(
          'https://api.groq.com/openai/v1/models',
          {
            headers: { Authorization: `Bearer ${apiKey}` },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to Groq successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `Groq returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'openai': {
        const apiKey = settings.openai.apiKey.trim();
        const baseUrl = (settings.openai.baseUrl || '').trim();
        if (!apiKey) {
          return { success: false, message: 'OpenAI API Key is required.' };
        }
        const cleanBase = baseUrl ? baseUrl.replace(/\/+$/, '') : 'https://api.openai.com/v1';
        const res = await fetchWithTimeout(
          `${cleanBase}/models`,
          {
            headers: { Authorization: `Bearer ${apiKey}` },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to OpenAI successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `OpenAI returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'gemini': {
        const apiKey = settings.gemini.apiKey.trim();
        if (!apiKey) {
          return { success: false, message: 'Google Gemini API Key is required.' };
        }
        const res = await fetchWithTimeout(
          'https://generativelanguage.googleapis.com/v1beta/models',
          {
            headers: { 'x-goog-api-key': apiKey },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to Google Gemini successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `Gemini returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'anthropic': {
        const apiKey = settings.anthropic.apiKey.trim();
        const model = (settings.anthropic.model || 'claude-3-5-haiku-20241022').trim();
        if (!apiKey) {
          return { success: false, message: 'Anthropic API Key is required.' };
        }
        const res = await fetchWithTimeout(
          'https://api.anthropic.com/v1/messages',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model,
              max_tokens: 1,
              messages: [{ role: 'user', content: 'hi' }],
            }),
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to Anthropic Claude successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `Anthropic returned ${res.status}: ${cleanErrorSnippet(text, 140)}` };
      }

      case 'deepgram': {
        const apiKey = settings.deepgram.apiKey.trim();
        if (!apiKey) {
          return { success: false, message: 'Deepgram API Key is required.' };
        }
        const res = await fetchWithTimeout(
          'https://api.deepgram.com/v1/projects',
          {
            headers: { Authorization: `Token ${apiKey}` },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to Deepgram successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `Deepgram returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'openrouter': {
        const apiKey = settings.openrouter.apiKey.trim();
        if (!apiKey) {
          return { success: false, message: 'OpenRouter API Key is required.' };
        }
        const res = await fetchWithTimeout(
          'https://openrouter.ai/api/v1/models',
          {
            headers: { Authorization: `Bearer ${apiKey}` },
          },
          { timeoutMs: 12_000 }
        );
        if (res.ok) {
          return { success: true, message: 'Connected to OpenRouter successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `OpenRouter returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'custom': {
        const baseUrl = settings.custom.baseUrl.trim();
        const apiKey = settings.custom.apiKey.trim();
        const customHeaders = settings.custom.customHeaders;
        if (!baseUrl) {
          return { success: false, message: 'Custom Base URL is required.' };
        }
        const cleanBase = baseUrl.replace(/\/+$/, '');
        const headers: Record<string, string> = { ...(customHeaders || {}) };
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

        const res = await fetchWithTimeout(`${cleanBase}/models`, { headers }, { timeoutMs: 12_000 });
        if (res.ok) {
          return { success: true, message: 'Connected to Custom endpoint successfully!' };
        }
        const text = await res.text();
        return { success: false, message: `Endpoint returned ${res.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      case 'cloudflare': {
        const accountId = settings.cloudflare.accountId.trim();
        const apiToken = settings.cloudflare.apiToken.trim();
        if (!accountId || !apiToken) {
          return { success: false, message: 'Cloudflare Account ID and API Token are required.' };
        }
        // Verify User API Token first; fall back to Account API Token verification endpoint
        const userRes = await fetchWithTimeout(
          'https://api.cloudflare.com/client/v4/user/tokens/verify',
          { headers: { Authorization: `Bearer ${apiToken}` } },
          { timeoutMs: 12_000 }
        );
        if (userRes.ok) {
          return { success: true, message: 'Cloudflare User API Token verified successfully!' };
        }
        const acctRes = await fetchWithTimeout(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/tokens/verify`,
          { headers: { Authorization: `Bearer ${apiToken}` } },
          { timeoutMs: 12_000 }
        );
        if (acctRes.ok) {
          return { success: true, message: 'Cloudflare Account API Token verified successfully!' };
        }
        const text = await acctRes.text();
        return { success: false, message: `Cloudflare returned ${acctRes.status}: ${cleanErrorSnippet(text, 120)}` };
      }

      default:
        return { success: false, message: `Unknown provider: ${provider}` };
    }
  } catch (err: any) {
    return { success: false, message: err.message || 'Connection failed' };
  }
}
