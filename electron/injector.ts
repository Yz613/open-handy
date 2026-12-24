import { clipboard, NativeImage } from 'electron';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface TargetAppSnapshot {
  app: string | null;
  pid: number;
  bundleId: string | null;
}

export interface PasteTarget extends TargetAppSnapshot {
  text: string;
}

interface SavedClipboard {
  text: string;
  html: string;
  rtf: string;
  image: NativeImage;
  hasImage: boolean;
}

function captureClipboard(): SavedClipboard {
  const image = clipboard.readImage();
  return {
    text: clipboard.readText(),
    html: clipboard.readHTML(),
    rtf: clipboard.readRTF(),
    image,
    hasImage: !image.isEmpty(),
  };
}

function restoreClipboard(saved: SavedClipboard) {
  try {
    if (saved.hasImage) {
      clipboard.writeImage(saved.image);
      return;
    }
    const payload: Electron.Data = {};
    if (saved.text) payload.text = saved.text;
    if (saved.html) payload.html = saved.html;
    if (saved.rtf) payload.rtf = saved.rtf;
    if (Object.keys(payload).length > 0) {
      clipboard.write(payload);
    } else {
      clipboard.clear();
    }
  } catch {
    // Ignore restore failure
  }
}

export class TextInjector {
  private lastActiveApp: string | null = null;
  private lastPid = 0;
  private lastBundleId: string | null = null;
  private nativePaste: ((target: PasteTarget) => Promise<boolean>) | null = null;

  public setNativePaste(fn: (target: PasteTarget) => Promise<boolean>) {
    this.nativePaste = fn;
  }

  public setFrontmostApp(name: string | null, pid?: number, bundleId?: string | null) {
    const trimmed = name?.trim() || '';
    if (trimmed === 'OpenHandy' || trimmed === 'Electron') return;
    if (!trimmed && (!pid || pid <= 0) && !bundleId?.trim()) return;

    // Replace all fields together so a new app name never inherits a stale PID from an earlier app
    this.lastActiveApp = trimmed || null;
    this.lastPid = pid && pid > 0 ? pid : 0;
    this.lastBundleId = bundleId?.trim() || null;
  }

  public snapshotTarget(): TargetAppSnapshot {
    return {
      app: this.lastActiveApp,
      pid: this.lastPid,
      bundleId: this.lastBundleId,
    };
  }

  /**
   * Captures the name, UNIX PID, and bundle ID of the currently focused macOS application.
   */
  public async captureFrontmostApp(): Promise<TargetAppSnapshot | null> {
    try {
      const script = [
        'tell application "System Events"',
        'set p to first application process whose frontmost is true',
        'set appName to name of p',
        'set appPid to unix id of p',
        'set appBundle to ""',
        'try',
        '  set appBundle to bundle identifier of p',
        'end try',
        'return appName & tab & (appPid as string) & tab & appBundle',
        'end tell',
      ].join('\n');

      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 1500 });
      const [appName = '', pidRaw = '', bundleId = ''] = stdout.trim().split('\t');
      const trimmed = appName.trim();
      const pid = Number(pidRaw) || 0;
      if (!trimmed || trimmed === 'OpenHandy' || trimmed === 'Electron') {
        return this.snapshotTarget();
      }
      this.setFrontmostApp(trimmed, pid, bundleId.trim() || null);
      return this.snapshotTarget();
    } catch (e) {
      console.warn('Could not capture frontmost app:', e);
      return null;
    }
  }

  /**
   * Injects the text into the active application and manages clipboard behavior.
   */
  public async pasteText(
    text: string,
    options: { autoPaste: boolean; copyToClipboard: boolean },
    targetSnapshot?: TargetAppSnapshot
  ): Promise<boolean> {
    if (!text || text.trim() === '') return false;

    // If neither autoPaste nor copyToClipboard is enabled, do not clobber user's clipboard
    if (!options.autoPaste && !options.copyToClipboard) {
      return false;
    }

    const previousClipboard = options.copyToClipboard ? null : captureClipboard();
    const target = targetSnapshot || this.snapshotTarget();

    try {
      clipboard.writeText(text);

      if (options.autoPaste) {
        if (this.nativePaste) {
          const pasted = await this.nativePaste({
            app: target.app,
            pid: target.pid,
            bundleId: target.bundleId,
            text,
          });
          if (pasted) {
            if (!options.copyToClipboard && previousClipboard !== null) {
              setTimeout(() => restoreClipboard(previousClipboard), 350);
            }
            return true;
          }
        }
        return false;
      }

      return true;
    } catch (err) {
      console.error('Failed to paste text:', err);
      return false;
    }
  }

  /**
   * Checks if macOS Accessibility permissions are granted for keystroke simulation
   */
  public async checkAccessibilityPermission(): Promise<boolean> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { systemPreferences } = require('electron');
      return systemPreferences.isTrustedAccessibilityClient(false);
    } catch {
      return false;
    }
  }

  /**
   * Opens macOS System Settings directly to the Accessibility pane
   */
  public async openAccessibilitySettings(): Promise<void> {
    try {
      await execFileAsync('open', [
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      ]);
    } catch (e) {
      console.error('Failed to open Accessibility settings', e);
    }
  }
}
