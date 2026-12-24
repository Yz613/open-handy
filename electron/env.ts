import * as fs from 'fs';
import * as path from 'path';

let envLoaded = false;

function applyEnvFile(filePath: string) {
  if (!filePath || !fs.existsSync(filePath)) return;
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = value;
      }
    }
  } catch (err) {
    console.warn(`Could not read env file ${filePath}:`, err);
  }
}

/** Load AI_GATEWAY_API_KEY and other vars from .env once. Existing process env wins. */
export function loadEnvFiles(forceReload: boolean = false) {
  if (envLoaded && !forceReload) return;
  envLoaded = true;
  const home = process.env.HOME || '';
  const candidates = [
    path.resolve(__dirname, '../.env'),
    path.join(process.cwd(), '.env'),
    path.join(home, 'Library/Application Support/open-handy/.env'),
  ];
  for (const file of candidates) applyEnvFile(file);
}

/**
 * Resolves the Vercel AI Gateway API key.
 * Explicit key entered in Settings wins; falls back to AI_GATEWAY_API_KEY from env / .env.
 */
export function gatewayApiKey(settingsKey?: string): string {
  const explicit = (settingsKey || '').trim();
  if (explicit) return explicit;
  loadEnvFiles();
  return (process.env.AI_GATEWAY_API_KEY || '').trim();
}

export function hasEnvGatewayApiKey(): boolean {
  loadEnvFiles();
  return Boolean((process.env.AI_GATEWAY_API_KEY || '').trim());
}
