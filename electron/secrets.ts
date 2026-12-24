import * as fs from 'fs';
import * as path from 'path';

interface StoredSecretEntry {
  encrypted: boolean;
  value: string;
}

function getSafeStorage(): {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
} | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron && electron.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === 'function') {
      return electron.safeStorage;
    }
  } catch {
    // Running outside Electron (e.g. unit tests)
  }
  return null;
}

/**
 * Local credential vault backed by Electron safeStorage (macOS Keychain) when available,
 * with strict 0600 file permissions and atomic writes.
 */
export class SecretsVault {
  private filePath: string;
  private cache: Record<string, StoredSecretEntry> = {};

  constructor(dataDir: string) {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    this.filePath = path.join(dataDir, 'secrets.enc.json');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.cache = parsed;
        }
      }
    } catch (err) {
      console.error('Failed to read secrets vault:', err);
      this.cache = {};
    }
  }

  private persist() {
    try {
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.cache, null, 2), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(tmp, 0o600); } catch { /* ignore */ }
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('Failed to persist secrets vault:', err);
    }
  }

  public isKeychainAvailable(): boolean {
    const ss = getSafeStorage();
    return Boolean(ss && ss.isEncryptionAvailable());
  }

  public setSecret(key: string, plainText: string): void {
    const trimmed = (plainText || '').trim();
    if (!trimmed) {
      this.deleteSecret(key);
      return;
    }

    const ss = getSafeStorage();
    if (ss && ss.isEncryptionAvailable()) {
      const encryptedBuf = ss.encryptString(trimmed);
      this.cache[key] = { encrypted: true, value: encryptedBuf.toString('base64') };
    } else {
      // Fallback encoding when running outside Electron (tests / headless)
      this.cache[key] = { encrypted: false, value: Buffer.from(trimmed, 'utf8').toString('base64') };
    }
    this.persist();
  }

  public getSecret(key: string): string {
    const entry = this.cache[key];
    if (!entry || !entry.value) return '';
    try {
      if (entry.encrypted) {
        const ss = getSafeStorage();
        if (!ss || !ss.isEncryptionAvailable()) return '';
        return ss.decryptString(Buffer.from(entry.value, 'base64')).trim();
      }
      return Buffer.from(entry.value, 'base64').toString('utf8').trim();
    } catch (err) {
      console.error(`Failed to decrypt secret for ${key}:`, err);
      return '';
    }
  }

  public hasSecret(key: string): boolean {
    return Boolean(this.cache[key]?.value);
  }

  public deleteSecret(key: string): void {
    if (key in this.cache) {
      delete this.cache[key];
      this.persist();
    }
  }
}
