import { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, nativeImage, NativeImage, shell, systemPreferences, session, clipboard } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFile, spawn, ChildProcess } from 'child_process';
import { AppStore, cleanSpeechLocally, applyVocabularyAndSnippets, DEFAULT_SETTINGS } from './store';
import { TextInjector, TargetAppSnapshot } from './injector';
import { loadEnvFiles, gatewayApiKey, hasEnvGatewayApiKey } from './env';
import {
  transcribeAudio,
  sttProviderConfigured,
  STTResult,
  createVercelLiveSession,
  VercelLiveTranscriptionSession,
} from './providers/stt';
import { processWithLLM } from './providers/llm';
import { testProviderConnection } from './providers/tester';
import {
  accountHealth,
  buildSettingsForAccount,
  buildSttExecutionPlan,
  resolveContextMatch,
  shouldSkipCloudLlmForShortUtterance,
  estimateDictationCostUsd,
  prewarmProviderConnections,
} from './providers/router';
import { HUDState, DictationRecord, AppSettings, ProviderAccount } from './providers/types';

loadEnvFiles();
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let tray: Tray | null = null;
let hudWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let isQuitting = false;
let keylistenerProcess: ChildProcess | null = null;
let keylistenerStdoutBuf = '';

// Persistent paste daemon (eliminates ~60ms process spawn on every paste)
let pasteDaemonProcess: ChildProcess | null = null;
let pasteDaemonReady = false;
let pasteDaemonStdoutBuf = '';
const pendingDaemonPastes = new Map<string, (ok: boolean) => void>();

const store = new AppStore();
const injector = new TextInjector();

let isRecording = false;
let recordingStartTime = 0;
let recordingTimer: NodeJS.Timeout | null = null;
let hudDismissTimer: NodeJS.Timeout | null = null;
let trayRebuildTimer: NodeJS.Timeout | null = null;
let hudReady = false;
let queuedHUDState: HUDState | null = null;
let hudWantsRecording = false;
let hudStartPayload: { liveStream?: boolean; deviceId?: string; compressRestAudio?: boolean } = {};
let latestLiveCaption = '';
let nativeListenerReady = false;
let keylistenerFailures = 0;
let pendingPaste: ((ok: boolean) => void) | null = null;
let recordingToken = 0;
let accessibilityWarned = false;
let activeLiveSession: VercelLiveTranscriptionSession | null = null;
let liveFinishPromise: Promise<STTResult> | null = null;
let activeRecordingTarget: TargetAppSnapshot | null = null;
let hudDisplayId: number | null = null;
let trayIdleIcon: NativeImage | null = null;
let trayRecordingIcon: NativeImage | null = null;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    openSettingsWindow('general');
  });
}

const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';

const TRAY_IDLE_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAhUlEQVR4nO2VSQ7AIAwDY6v//zK9V1QkxBFCMFfCxCwCs8vpIDm/ZV0QNE45aYuhePWe8XQAKdTqboA4tMXw+ABP4VPrmsudjqBV1HIw3tu60VEgUk+L4VmZ/C/ATwPPpRzWwCH5NvbiclMtjNbC5mgqHyYD9IJMuWiLwU6XsATWaC8b8QJzLA8x5euh8wAAAABJRU5ErkJggg==';
const TRAY_RECORDING_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAoUlEQVR4nO2WOQ6AIBBFZ344kNZyfK31RlpqjOAsEGLkVSbyF4KARJ3O32GLaJ+GPWm4bCpPLhVsLYIa4ZrxqBGu0aFWuFSPmuESn+ByntfzOY4mCzbN/hp8J1PkaWeAGgO1Ijd7yXt3gcLgewXiy9eu3A2gxrDrIFKcA6nLKZAH4+EjXgJW3u0WH3jE3nBRAU8JiQ4lzSzjmRr/E3Y61JoDxbY+l9zw4b0AAAAASUVORK5CYII=';

function resolveProjectDir(): string {
  const candidates = [path.resolve(__dirname, '..'), process.cwd()];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  return app.isPackaged ? path.resolve(process.resourcesPath, '../..') : path.resolve(__dirname, '..');
}

function openDirInEditor(dir: string) {
  const tryEditor = (cmd: string, onFail: () => void) => {
    execFile(cmd, [dir], (err) => {
      if (err) onFail();
    });
  };
  tryEditor('cursor', () => {
    tryEditor('code', () => {
      void shell.openPath(dir);
    });
  });
}

function createTrayIcon(recording: boolean = false): NativeImage {
  if (recording) {
    if (!trayRecordingIcon) {
      trayRecordingIcon = nativeImage.createFromDataURL(TRAY_RECORDING_DATA_URL).resize({ width: 18, height: 18 });
    }
    return trayRecordingIcon;
  }
  if (!trayIdleIcon) {
    trayIdleIcon = nativeImage.createFromDataURL(TRAY_IDLE_DATA_URL).resize({ width: 18, height: 18 });
    trayIdleIcon.setTemplateImage(true);
  }
  return trayIdleIcon;
}

function scheduleTrayMenuUpdate() {
  if (trayRebuildTimer) clearTimeout(trayRebuildTimer);
  trayRebuildTimer = setTimeout(() => {
    trayRebuildTimer = null;
    updateTrayMenu();
  }, 250);
}

function updateTrayMenu() {
  if (!tray) return;
  if (trayRebuildTimer) {
    clearTimeout(trayRebuildTimer);
    trayRebuildTimer = null;
  }

  tray.setImage(createTrayIcon(isRecording));

  const settings = store.getSettings();
  const activePreset = settings.presets.find((p) => p.id === settings.activePresetId) || settings.presets[0];
  const activeProfile = settings.profiles.find((p) => p.id === settings.activeProfileId) || settings.profiles[0];

  const usage = store.getUsageStats();
  const usageDisplay = usage.totalMinutes >= 1
    ? `${usage.totalMinutes}m (${usage.totalDictations} dictations)`
    : `${usage.totalSeconds}s (${usage.totalDictations} dictations)`;

  const projectDir = resolveProjectDir();
  const isDevWorkspace = !app.isPackaged && fs.existsSync(path.join(projectDir, 'package.json'));

  const menuTemplate: Electron.MenuItemConstructorOptions[] = [
    {
      label: isRecording ? '⏹ Stop Dictation' : '🎙 Start Dictation',
      accelerator: isModifierHotkey(settings.hotkey) ? undefined : settings.hotkey,
      click: () => toggleRecording(),
    },
    { type: 'separator' },
    {
      label: `Profile: ${activeProfile?.name || 'Personal'}`,
      submenu: settings.profiles.map((profile) => ({
        label: profile.name,
        type: 'radio',
        checked: profile.id === settings.activeProfileId,
        click: () => {
          const updated = store.applyProfile(profile.id);
          updateTrayMenu();
          hudWindow?.webContents.send('settings-changed', updated);
          settingsWindow?.webContents.send('settings-changed', updated);
        },
      })),
    },
    {
      label: `Mode: ${activePreset?.name || 'Raw'}`,
      submenu: settings.presets.map((preset) => ({
        label: preset.name,
        type: 'radio',
        checked: preset.id === settings.activePresetId,
        click: () => {
          const updated = store.updateSettings({ activePresetId: preset.id });
          updateTrayMenu();
          settingsWindow?.webContents.send('settings-changed', updated);
        },
      })),
    },
    { type: 'separator' },
    {
      label: '⚙️ Settings...',
      accelerator: 'CommandOrControl+,',
      click: () => openSettingsWindow('general'),
    },
    {
      label: '📜 Dictation History...',
      accelerator: 'CommandOrControl+H',
      click: () => openSettingsWindow('history'),
    },
    {
      label: `⏱ Usage: ${usageDisplay}`,
      click: () => openSettingsWindow('history'),
    },
    {
      label: '🚀 Open at Login',
      type: 'checkbox',
      checked: settings.openAtLogin ?? true,
      click: (item) => {
        const nextState = item.checked;
        store.updateSettings({ openAtLogin: nextState });
        setLaunchAtLogin(nextState);
        updateTrayMenu();
        settingsWindow?.webContents.send('settings-changed', store.getSettings());
      },
    },
  ];

  if (isDevWorkspace) {
    menuTemplate.push(
      { type: 'separator' },
      { label: '✏️ Edit Source Code...', click: () => openDirInEditor(projectDir) },
      { label: '📁 Open Project Folder...', click: () => { void shell.openPath(projectDir); } }
    );
  }

  menuTemplate.push(
    { type: 'separator' },
    { label: 'Quit OpenHandy', accelerator: 'CommandOrControl+Q', click: () => app.quit() }
  );

  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate));
}

function hudBounds() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const area = display.workArea;
  const hudWidth = 500;
  const hudHeight = 128;
  return {
    x: Math.round(area.x + (area.width - hudWidth) / 2),
    y: Math.round(area.y + area.height - hudHeight - 16),
    width: hudWidth,
    height: hudHeight,
  };
}

function probeDevServer(page: string): Promise<boolean> {
  if (app.isPackaged) return Promise.resolve(false);
  return new Promise((resolve) => {
    const req = http.get(`${VITE_DEV_SERVER_URL}/${page}`, (res) => {
      res.resume();
      resolve((res.statusCode || 500) < 500);
    });
    req.setTimeout(400, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function loadRenderer(win: BrowserWindow, page: string) {
  const distFile = path.join(__dirname, '../dist', page);
  if (await probeDevServer(page)) {
    await win.loadURL(`${VITE_DEV_SERVER_URL}/${page}`);
    return;
  }
  if (fs.existsSync(distFile)) {
    await win.loadFile(distFile);
    return;
  }
  await win.loadURL(`${VITE_DEV_SERVER_URL}/${page}`);
}

function createHUDWindow() {
  const bounds = hudBounds();

  hudWindow = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    show: false,
    roundedCorners: false,
    type: 'panel',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });

  hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  hudWindow.setAlwaysOnTop(true, 'screen-saver');
  hudWindow.webContents.setBackgroundThrottling(false);

  hudWindow.webContents.on('did-finish-load', () => {
    hudReady = true;
    if (queuedHUDState) {
      hudWindow?.webContents.send('hud-state-change', queuedHUDState);
    }
    if (hudWantsRecording) {
      hudWindow?.webContents.send('start-recording', hudStartPayload);
    }
  });

  hudWindow.on('closed', () => {
    hudWindow = null;
    hudReady = false;
  });

  void loadRenderer(hudWindow, 'hud.html');
}

function openSettingsWindow(initialTab: string = 'general') {
  if (process.platform === 'darwin') {
    app.dock?.show();
  }

  if (settingsWindow) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    settingsWindow.webContents.send('switch-tab', initialTab);
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 860,
    minHeight: 580,
    title: 'OpenHandy Settings',
    titleBarStyle: 'hiddenInset',
    vibrancy: 'sidebar',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  void loadRenderer(settingsWindow, 'index.html');

  settingsWindow.once('ready-to-show', () => {
    settingsWindow?.show();
    settingsWindow?.focus();
    if (initialTab !== 'general') {
      settingsWindow?.webContents.send('switch-tab', initialTab);
    }
  });

  settingsWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      settingsWindow?.hide();
      if (process.platform === 'darwin') {
        app.dock?.hide();
      }
    }
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

const MODIFIER_HOTKEYS = [
  'LeftControl', 'RightControl', 'LeftOption', 'RightOption',
  'LeftCommand', 'RightCommand', 'LeftShift', 'RightShift', 'Fn', 'CapsLock'
];

function isModifierHotkey(hotkey: string): boolean {
  if (!hotkey) return false;
  return MODIFIER_HOTKEYS.some((m) => m.toLowerCase() === hotkey.toLowerCase().trim());
}

function getAppBundlePath(): string {
  if (app.isPackaged) {
    return path.resolve(process.resourcesPath, '../../');
  }
  if (fs.existsSync('/Applications/OpenHandy.app')) {
    return '/Applications/OpenHandy.app';
  }
  const releasePath = path.join(__dirname, '../release/mac-arm64/OpenHandy.app');
  if (fs.existsSync(releasePath)) {
    return releasePath;
  }
  return '';
}

function setLaunchAtLogin(enabled: boolean) {
  const isMac = process.platform === 'darwin';
  try {
    const bundlePath = getAppBundlePath();
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: isMac,
      ...(bundlePath && !app.isPackaged ? { path: bundlePath } : {}),
    });
  } catch (err) {
    console.warn('app.setLoginItemSettings failed:', err);
  }

  if (isMac) {
    try {
      const bundlePath = getAppBundlePath();
      if (enabled) {
        if (bundlePath && fs.existsSync(bundlePath)) {
          const escapedPath = bundlePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          const script = `tell application "System Events"\nif not (exists (login item "OpenHandy")) then\nmake new login item at end with properties {path:"${escapedPath}", hidden:false, name:"OpenHandy"}\nend if\nend tell`;
          execFile('osascript', ['-e', script], (err) => {
            if (err) console.warn('Could not add login item via AppleScript:', err.message);
          });
        }
      } else {
        const script = `tell application "System Events"\nif exists (login item "OpenHandy") then\ndelete (every login item whose name is "OpenHandy")\nend if\nend tell`;
        execFile('osascript', ['-e', script], (err) => {
          if (err) console.warn('Could not remove login item via AppleScript:', err.message);
        });
      }
    } catch (err) {
      console.warn('macOS login item sync failed:', err);
    }
  }
}

function getHelperPath(name: string): string {
  const prodPath = path.join(process.resourcesPath, 'bin', name);
  if (fs.existsSync(prodPath)) return prodPath;
  const devPath = path.join(__dirname, '../bin', name);
  if (fs.existsSync(devPath)) return devPath;
  return path.join(__dirname, '../../bin', name);
}

function getKeylistenerPath(): string {
  return getHelperPath('keylistener');
}

function updateNativeKeyListener(key: string, mode: string) {
  if (keylistenerProcess && keylistenerProcess.stdin?.writable) {
    keylistenerProcess.stdin.write(JSON.stringify({ cmd: 'set_hotkey', key, mode }) + '\n');
  }
}

function initNativeKeyListener() {
  if (keylistenerProcess) return;
  const exePath = getKeylistenerPath();
  if (!fs.existsSync(exePath)) {
    console.warn('Native keylistener binary not found at:', exePath);
    return;
  }

  const settings = store.getSettings();
  const args = ['--key', settings.hotkey, '--mode', settings.hotkeyMode];

  try {
    keylistenerStdoutBuf = '';
    keylistenerProcess = spawn(exePath, args, { stdio: ['pipe', 'pipe', 'inherit'] });

    keylistenerProcess.stdout?.on('data', (chunk: Buffer) => {
      keylistenerStdoutBuf += chunk.toString('utf8');
      let nlIndex = keylistenerStdoutBuf.indexOf('\n');
      while (nlIndex !== -1) {
        const line = keylistenerStdoutBuf.slice(0, nlIndex).trim();
        keylistenerStdoutBuf = keylistenerStdoutBuf.slice(nlIndex + 1);
        if (line) {
          try {
            handleKeyListenerMessage(JSON.parse(line));
          } catch (_) { /* ignore */ }
        }
        nlIndex = keylistenerStdoutBuf.indexOf('\n');
      }
    });

    keylistenerProcess.on('exit', (code) => {
      keylistenerProcess = null;
      keylistenerStdoutBuf = '';
      nativeListenerReady = false;
      if (pendingPaste) {
        pendingPaste(false);
        pendingPaste = null;
      }
      if (isQuitting) return;
      keylistenerFailures += code === 0 ? 0 : 1;
      if (keylistenerFailures <= 6) {
        setTimeout(() => initNativeKeyListener(), 800);
      }
    });
  } catch (err) {
    console.error('Failed to start native keylistener:', err);
  }
}

function initPasteDaemon() {
  if (pasteDaemonProcess) return;
  const exePath = getKeylistenerPath();
  if (!fs.existsSync(exePath)) return;

  try {
    pasteDaemonStdoutBuf = '';
    pasteDaemonProcess = spawn(exePath, ['--paste-daemon'], { stdio: ['pipe', 'pipe', 'ignore'] });

    pasteDaemonProcess.stdout?.on('data', (chunk: Buffer) => {
      pasteDaemonStdoutBuf += chunk.toString('utf8');
      let nl = pasteDaemonStdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = pasteDaemonStdoutBuf.slice(0, nl).trim();
        pasteDaemonStdoutBuf = pasteDaemonStdoutBuf.slice(nl + 1);
        if (line) {
          try {
            const msg = JSON.parse(line);
            if (msg.event === 'paste_daemon_ready') {
              pasteDaemonReady = true;
            } else if (typeof msg.id === 'string') {
              const resolver = pendingDaemonPastes.get(msg.id);
              if (resolver) {
                pendingDaemonPastes.delete(msg.id);
                resolver(Boolean(msg.ok));
              }
            }
          } catch { /* ignore */ }
        }
        nl = pasteDaemonStdoutBuf.indexOf('\n');
      }
    });

    pasteDaemonProcess.on('exit', () => {
      pasteDaemonProcess = null;
      pasteDaemonReady = false;
      pasteDaemonStdoutBuf = '';
      for (const [, resolve] of pendingDaemonPastes) {
        resolve(false);
      }
      pendingDaemonPastes.clear();
      if (!isQuitting) {
        setTimeout(() => initPasteDaemon(), 1000);
      }
    });
  } catch (err) {
    console.warn('Failed to start paste daemon:', err);
  }
}

function requestNativePaste(target: { app: string | null; pid: number; bundleId: string | null; text: string }): Promise<boolean> {
  // Fast path: persistent paste daemon (0ms spawn overhead)
  if (pasteDaemonReady && pasteDaemonProcess && pasteDaemonProcess.stdin?.writable) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        if (pendingDaemonPastes.delete(id)) {
          resolve(false);
        }
      }, 2500);

      pendingDaemonPastes.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });

      try {
        pasteDaemonProcess!.stdin!.write(
          JSON.stringify({
            id,
            pid: target.pid || 0,
            app: target.app || '',
            bundleId: target.bundleId || '',
            text: target.text || '',
          }) + '\n'
        );
      } catch {
        clearTimeout(timer);
        pendingDaemonPastes.delete(id);
        resolve(false);
      }
    });
  }

  // Fallback: one-shot helper spawn
  return new Promise((resolve) => {
    const exePath = getKeylistenerPath();
    if (!fs.existsSync(exePath)) {
      resolve(false);
      return;
    }
    const child = spawn(exePath, ['--paste', String(target.pid || 0), '--app', target.app || ''], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.stdin?.end(target.text || '');
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      resolve(false);
    }, 3000);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

function handleKeyListenerMessage(msg: any) {
  if (msg.event === 'ready') {
    nativeListenerReady = true;
    keylistenerFailures = 0;
    globalShortcut.unregisterAll();
    const current = store.getSettings();
    updateNativeKeyListener(current.hotkey, current.hotkeyMode);
    return;
  }

  if (msg.event === 'error') {
    console.error('Key listener:', msg.message);
    if (!accessibilityWarned) {
      accessibilityWarned = true;
      setHUDState({
        status: 'error',
        message: msg.message || 'Enable Accessibility for OpenHandy, then try again.',
      });
      scheduleHUDIdle(4200, recordingToken);
    }
    return;
  }

  if (msg.event === 'paste_done') {
    pendingPaste?.(Boolean(msg.ok));
    pendingPaste = null;
    return;
  }

  if (msg.event === 'trigger') {
    const appName = typeof msg.app === 'string' ? msg.app : '';
    const pid = Number(msg.pid) || 0;
    const bundleId = typeof msg.bundleId === 'string' ? msg.bundleId : '';
    if (msg.action === 'toggle') {
      if (!isRecording) injector.setFrontmostApp(appName, pid, bundleId);
      toggleRecording();
    } else if (msg.action === 'start') {
      startRecording(appName, pid, bundleId);
    } else if (msg.action === 'stop') {
      stopRecording();
    } else if (msg.action === 'cancel') {
      cancelRecording();
    }
  } else if (msg.event === 'recorded_key') {
    settingsWindow?.webContents.send('native-key-recorded', msg);
  }
}

function registerGlobalHotkey(targetHotkey?: string): { success: boolean; error?: string } {
  const settings = store.getSettings();
  const hotkeyToTest = targetHotkey !== undefined ? targetHotkey : settings.hotkey;
  if (!hotkeyToTest || !hotkeyToTest.trim()) {
    globalShortcut.unregisterAll();
    updateNativeKeyListener('', settings.hotkeyMode);
    return { success: true };
  }

  if (isModifierHotkey(hotkeyToTest)) {
    globalShortcut.unregisterAll();
    updateNativeKeyListener(hotkeyToTest, settings.hotkeyMode);
    return { success: true };
  }

  if (nativeListenerReady && keylistenerProcess) {
    globalShortcut.unregisterAll();
    updateNativeKeyListener(hotkeyToTest, settings.hotkeyMode);
    return { success: true };
  }

  const normalized = hotkeyToTest
    .replace(/Option/gi, 'Alt')
    .replace(/Cmd/gi, 'CommandOrControl')
    .replace(/Ctrl/gi, 'Control')
    .trim();

  try {
    globalShortcut.unregisterAll();
    const success = globalShortcut.register(normalized, () => toggleRecording());

    if (!success) {
      if (settings.hotkey && settings.hotkey !== normalized) {
        try {
          if (isModifierHotkey(settings.hotkey)) {
            updateNativeKeyListener(settings.hotkey, settings.hotkeyMode);
          } else {
            globalShortcut.register(settings.hotkey, () => toggleRecording());
          }
        } catch (_) {}
      }
      return {
        success: false,
        error: `macOS could not register "${hotkeyToTest}". This shortcut may already be reserved by macOS (e.g. Spotlight) or another app.`,
      };
    } else {
      updateNativeKeyListener(normalized, settings.hotkeyMode);
      return { success: true };
    }
  } catch (err: any) {
    return {
      success: false,
      error: `Invalid shortcut format: ${err.message || 'Please use a valid combination.'}`,
    };
  }
}

function revealHUD() {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const visible = hudWindow.isVisible();
  if (visible && display.id === hudDisplayId) return;

  const displayChanged = display.id !== hudDisplayId;
  hudDisplayId = display.id;
  if (!visible || displayChanged) {
    const area = display.workArea;
    hudWindow.setBounds({
      x: Math.round(area.x + (area.width - 500) / 2),
      y: Math.round(area.y + area.height - 128 - 16),
      width: 500,
      height: 128,
    });
  }
  if (!visible) {
    hudWindow.setAlwaysOnTop(true, 'screen-saver');
    hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    hudWindow.showInactive();
  }
  hudWindow.moveTop();
}

function clearHUDDismissTimer() {
  if (hudDismissTimer) {
    clearTimeout(hudDismissTimer);
    hudDismissTimer = null;
  }
}

function scheduleHUDIdle(delayMs: number, expectedToken?: number) {
  clearHUDDismissTimer();
  hudDismissTimer = setTimeout(() => {
    hudDismissTimer = null;
    if (isRecording) return;
    if (expectedToken !== undefined && recordingToken !== expectedToken) return;
    setHUDState({ status: 'idle' });
  }, delayMs);
}

function setHUDState(state: HUDState) {
  clearHUDDismissTimer();
  queuedHUDState = state;
  if (!hudWindow || hudWindow.isDestroyed()) return;

  if (state.status === 'idle') {
    hudDisplayId = null;
    if (hudWindow.isVisible()) hudWindow.hide();
  } else {
    revealHUD();
  }

  if (hudReady && !hudWindow.webContents.isLoading()) {
    hudWindow.webContents.send('hud-state-change', state);
  }
}

function notifyHUD(
  channel: 'start-recording' | 'stop-recording' | 'cancel-recording',
  payload?: { liveStream?: boolean; deviceId?: string; compressRestAudio?: boolean }
) {
  if (channel === 'start-recording') {
    hudWantsRecording = true;
    hudStartPayload = payload || {};
  }
  if (channel === 'stop-recording' || channel === 'cancel-recording') {
    hudWantsRecording = false;
    hudStartPayload = {};
  }
  if (hudWindow && hudReady && !hudWindow.webContents.isLoading()) {
    if (channel === 'start-recording') {
      hudWindow.webContents.send(channel, hudStartPayload);
    } else {
      hudWindow.webContents.send(channel);
    }
  }
}

function canUseCompressedRestAudio(settings: AppSettings): boolean {
  if (!settings.compressRestAudio) return false;
  if (!sttProviderConfigured(settings)) return false; // macOS localstt requires WAV
  if (settings.activeSttProvider === 'local') return false;
  // Classic Cloudflare @cf/openai/whisper expects raw WAV/PCM; turbo accepts base64 any format
  if (
    settings.activeSttProvider === 'cloudflare' &&
    !(settings.cloudflare.sttModel || '').toLowerCase().includes('turbo')
  ) {
    return false;
  }
  return true;
}

function startRecording(fromApp?: string, pid?: number, bundleId?: string) {
  if (isRecording) return;
  isRecording = true;
  recordingToken += 1;
  const token = recordingToken;
  latestLiveCaption = '';

  if (activeLiveSession) {
    activeLiveSession.cancel();
    activeLiveSession = null;
  }
  liveFinishPromise = null;

  const settings = store.getSettings();
  const plan = buildSttExecutionPlan(settings, store, accountHealth);
  const primarySettings = plan[0]?.settings || settings;

  // Speculatively warm DNS + TCP + TLS 1.3 while the user is speaking (0ms handshake on stop)
  prewarmProviderConnections(primarySettings);

  activeLiveSession = createVercelLiveSession(primarySettings, (partialText) => {
    if (!isRecording || recordingToken !== token || !settings.liveCaptions) return;
    latestLiveCaption = partialText;
    const elapsed = Math.floor((Date.now() - recordingStartTime) / 1000);
    setHUDState({ status: 'listening', elapsedSeconds: elapsed, partialText });
  });

  if ((fromApp && fromApp.trim()) || (pid && pid > 0) || (bundleId && bundleId.trim())) {
    injector.setFrontmostApp(fromApp || null, pid, bundleId);
    activeRecordingTarget = injector.snapshotTarget();
  } else {
    activeRecordingTarget = injector.snapshotTarget();
    void injector.captureFrontmostApp().then((snap) => {
      if (snap && recordingToken === token) {
        activeRecordingTarget = snap;
      }
    });
  }

  recordingStartTime = Date.now();
  setHUDState({ status: 'listening', elapsedSeconds: 0 });
  notifyHUD('start-recording', {
    liveStream: Boolean(activeLiveSession),
    deviceId: settings.audioInputDeviceId || '',
    compressRestAudio: !activeLiveSession && canUseCompressedRestAudio(primarySettings),
  });

  if (recordingTimer) clearInterval(recordingTimer);
  recordingTimer = setInterval(() => {
    if (!isRecording || recordingToken !== token) return;
    const elapsed = Math.floor((Date.now() - recordingStartTime) / 1000);
    setHUDState({
      status: 'listening',
      elapsedSeconds: elapsed,
      partialText: latestLiveCaption || undefined,
    });
  }, 1000);

  updateTrayMenu();
}

function stopRecording() {
  if (!isRecording) return;
  isRecording = false;
  const token = recordingToken;

  if (recordingTimer) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }

  notifyHUD('stop-recording');
  setHUDState({ status: 'transcribing', providerName: 'audio' });
  updateTrayMenu();

  setTimeout(() => {
    if (recordingToken !== token || isRecording) return;
    if (queuedHUDState?.status === 'transcribing' && queuedHUDState.providerName === 'audio') {
      setHUDState({ status: 'error', message: 'No audio was captured. Allow microphone access and try again.' });
      scheduleHUDIdle(3200, token);
    }
  }, 5000);
}

function cancelRecording() {
  if (!isRecording) return;
  isRecording = false;
  recordingToken += 1;
  activeRecordingTarget = null;
  latestLiveCaption = '';

  if (activeLiveSession) {
    activeLiveSession.cancel();
    activeLiveSession = null;
  }
  liveFinishPromise = null;

  if (recordingTimer) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }

  notifyHUD('cancel-recording');
  setHUDState({ status: 'idle' });
  updateTrayMenu();
}

function toggleRecording() {
  if (isRecording) {
    stopRecording();
  } else {
    startRecording();
  }
}

async function transcribeLocally(audioBuffer: Buffer): Promise<STTResult> {
  const exe = getHelperPath('localstt');
  if (!fs.existsSync(exe)) {
    throw new Error('Add an API key in Settings. On-device transcription is unavailable.');
  }

  const tmp = path.join(os.tmpdir(), `openhandy-${crypto.randomUUID()}.wav`);
  await fs.promises.writeFile(tmp, audioBuffer);

  return new Promise((resolve, reject) => {
    const child = spawn(exe, [tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const cleanup = () => { fs.unlink(tmp, () => {}); };

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch (_) {}
      cleanup();
      reject(new Error('On-device speech recognition timed out.'));
    }, 45_000);

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      cleanup();
      reject(err);
    });
    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      cleanup();
      const line = stdout.trim().split('\n').filter(Boolean).pop() || '';
      try {
        const parsed = JSON.parse(line) as { text?: string; error?: string };
        if (parsed.error) {
          reject(new Error(parsed.error));
          return;
        }
        resolve({
          text: (parsed.text || '').trim(),
          provider: 'local',
          model: 'macOS Speech',
        });
      } catch {
        reject(new Error(stderr.trim() || 'On-device transcription failed.'));
      }
    });
  });
}

function getActiveLlmModelName(s: AppSettings): string | undefined {
  switch (s.activeLlmProvider) {
    case 'azure': return s.azure.llmDeployment;
    case 'vercel': return s.vercel.llmModel;
    case 'groq': return s.groq.llmModel;
    case 'openai': return s.openai.llmModel;
    case 'anthropic': return s.anthropic.model;
    case 'gemini': return s.gemini.model;
    case 'openrouter': return s.openrouter.model;
    case 'cloudflare': return s.cloudflare.llmModel;
    case 'custom': return s.custom.llmModel;
    default: return undefined;
  }
}

function resolveLlmSettings(baseSettings: AppSettings, overrideProvider?: AppSettings['activeLlmProvider']): AppSettings {
  let effective = overrideProvider
    ? { ...baseSettings, activeLlmProvider: overrideProvider }
    : baseSettings;

  if (effective.activeLlmAccountId && !overrideProvider) {
    const acct = effective.accounts.find((a) => a.id === effective.activeLlmAccountId && a.enabled);
    if (acct) {
      effective = buildSettingsForAccount(effective, acct, store.getAccountSecret(acct.id), 'llm');
    }
  }
  return effective;
}

async function runDictationPipeline(params: {
  audioBuffer: Buffer;
  mimeType: string;
  durationSeconds: number;
  jobToken: number;
  jobTarget: TargetAppSnapshot;
  liveSession?: VercelLiveTranscriptionSession | null;
  pendingFinish?: Promise<STTResult> | null;
  overrideAccountId?: string;
  skipPaste?: boolean;
  saveOnFailure?: boolean;
}): Promise<{ text: string; record: DictationRecord }> {
  const {
    audioBuffer,
    mimeType,
    durationSeconds,
    jobToken,
    jobTarget,
    liveSession,
    pendingFinish,
    overrideAccountId,
    skipPaste = false,
    saveOnFailure = true,
  } = params;

  const pipelineStart = Date.now();
  const settings = store.getSettings();
  const canUpdateHUD = () => !skipPaste && !isRecording && recordingToken === jobToken;

  // Context-aware app matching (selects ideal preset/LLM/account for focused app)
  const contextMatch = resolveContextMatch(jobTarget, settings);
  const preferredAccountId = overrideAccountId || contextMatch.accountId;
  const plan = buildSttExecutionPlan(settings, store, accountHealth, preferredAccountId);

  // 1. Transcription Stage with Multi-Account Health-Aware Failover
  const sttStart = Date.now();
  let sttResult: STTResult | null = null;
  let usedAccountId: string | undefined;
  let usedAccountLabel: string | undefined;
  let lastSttError: Error | null = null;

  // First try active live WebSocket session if present
  if (pendingFinish || liveSession) {
    const primary = plan[0];
    if (canUpdateHUD()) {
      setHUDState({ status: 'transcribing', providerName: primary?.accountLabel || settings.activeSttProvider.toUpperCase() });
    }
    try {
      sttResult = await (pendingFinish ?? liveSession!.finish(4500));
      usedAccountId = primary?.accountId;
      usedAccountLabel = primary?.accountLabel;
      if (primary) accountHealth.recordSuccess(primary.key);
    } catch (liveErr: any) {
      console.warn('Live WebSocket transcription fallback to buffer:', liveErr);
    }
  }

  // Execute ordered plan with automatic cross-account failover
  if (!sttResult) {
    for (const candidate of plan) {
      const isLocal = candidate.provider === 'local' || !sttProviderConfigured(candidate.settings);
      if (canUpdateHUD()) {
        setHUDState({
          status: 'transcribing',
          providerName: isLocal ? 'this Mac' : candidate.accountLabel,
        });
      }

      try {
        if (isLocal) {
          sttResult = await transcribeLocally(audioBuffer);
        } else {
          sttResult = await transcribeAudio(audioBuffer, mimeType, candidate.settings);
        }
        usedAccountId = candidate.accountId;
        usedAccountLabel = isLocal ? 'Apple macOS Speech' : candidate.accountLabel;
        accountHealth.recordSuccess(candidate.key);
        break;
      } catch (err: any) {
        lastSttError = err instanceof Error ? err : new Error(String(err));
        accountHealth.recordFailure(candidate.key, lastSttError.message);
        console.warn(`STT candidate "${candidate.accountLabel}" failed:`, lastSttError.message);
        if (!settings.autoFailover) break;
      }
    }
  }

  if (!sttResult) {
    const errMsg = lastSttError?.message || 'Transcription failed';
    if (saveOnFailure) {
      store.saveFailedAudio(audioBuffer, {
        durationSeconds,
        mimeType,
        error: errMsg.slice(0, 180),
        provider: plan[0]?.accountLabel || settings.activeSttProvider,
        targetApp: jobTarget.app || undefined,
      });
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.webContents.send('failed-audio-updated', store.getFailedAudios());
      }
    }
    throw lastSttError || new Error(errMsg);
  }

  const sttMs = Date.now() - sttStart;
  const rawTranscript = sttResult.text.trim();
  if (!rawTranscript) {
    throw new Error('No speech was detected.');
  }

  // 2. Post-Processing Stage (Smart Short-Utterance Routing + LLM + Local Polisher + Dictionary/Snippets)
  const llmStart = Date.now();
  let finalText = rawTranscript;
  const activePreset =
    settings.presets.find((p) => p.id === contextMatch.presetId) ||
    settings.presets.find((p) => p.id === settings.activePresetId) ||
    settings.presets[0];

  const llmSettings = resolveLlmSettings(settings, contextMatch.llmProvider);
  let actualLlmProvider = llmSettings.activeLlmProvider;

  if (activePreset && activePreset.id !== 'raw') {
    const skipCloudForSpeed = shouldSkipCloudLlmForShortUtterance(rawTranscript, activePreset, settings);
    if (llmSettings.activeLlmProvider !== 'none' && !skipCloudForSpeed) {
      if (canUpdateHUD()) {
        setHUDState({
          status: 'polishing',
          providerName: llmSettings.activeLlmProvider.toUpperCase(),
          presetName: activePreset.name,
        });
      }
      try {
        const llmResult = await processWithLLM(rawTranscript, activePreset, llmSettings);
        const polished = llmResult.text.trim();
        finalText = polished || cleanSpeechLocally(rawTranscript);
      } catch (llmErr) {
        console.warn('LLM post-processing failed, falling back to local speech cleanup:', llmErr);
        actualLlmProvider = 'none';
        finalText = cleanSpeechLocally(rawTranscript);
      }
    } else {
      actualLlmProvider = 'none';
      finalText = cleanSpeechLocally(rawTranscript);
    }
  } else {
    actualLlmProvider = 'none';
  }

  // Always apply deterministic Personal Dictionary replacements & spoken macros
  finalText = applyVocabularyAndSnippets(finalText, settings.vocabulary, settings.snippets);
  const llmMs = Date.now() - llmStart;

  // 3. Inject Text (Persistent Paste Daemon)
  const pasteStart = Date.now();
  let pasteSuccess = false;
  if (!skipPaste) {
    if (canUpdateHUD() && hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.hide();
    }
    pasteSuccess = await injector.pasteText(
      finalText,
      { autoPaste: settings.autoPaste, copyToClipboard: settings.copyToClipboard },
      jobTarget
    );
  } else {
    clipboard.writeText(finalText);
  }
  const pasteMs = Date.now() - pasteStart;
  const totalMs = Date.now() - pipelineStart;

  const roundedDuration = Math.max(1, Math.round(durationSeconds));
  const record: DictationRecord = {
    id: `rec_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    timestamp: Date.now(),
    durationSeconds: roundedDuration,
    rawTranscript,
    finalOutput: finalText,
    sttProvider: sttResult.provider,
    sttModel: sttResult.model,
    llmProvider: actualLlmProvider,
    llmModel: actualLlmProvider === 'none' ? undefined : getActiveLlmModelName(llmSettings),
    presetId: activePreset?.id || 'clean',
    presetName: activePreset?.name || 'Clean & Polish',
    charCount: finalText.length,
    wordCount: finalText.split(/\s+/).filter(Boolean).length,
    accountId: usedAccountId,
    accountLabel: usedAccountLabel,
    targetApp: jobTarget.app || undefined,
    detectedLanguage: sttResult.detectedLanguage,
    timings: { sttMs, llmMs, pasteMs, totalMs },
    estimatedCostUsd: estimateDictationCostUsd(sttResult.provider, sttResult.model, roundedDuration),
  };

  if (canUpdateHUD()) {
    const preview = finalText.length > 38 ? finalText.slice(0, 38) + '...' : finalText;
    if (settings.autoPaste && pasteSuccess) {
      setHUDState({ status: 'pasted', previewText: preview });
    } else if (settings.copyToClipboard || settings.autoPaste) {
      setHUDState({ status: 'copied', previewText: preview });
    } else {
      setHUDState({ status: 'idle' });
    }
    if (settings.autoPaste || settings.copyToClipboard) {
      scheduleHUDIdle(1800, jobToken);
    }
  }

  setImmediate(() => {
    store.addHistoryRecord(record);
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('history-updated', record);
      settingsWindow.webContents.send('usage-updated', store.getUsageStats());
    }
    updateTrayMenu();
  });

  return { text: finalText, record };
}

// IPC Handlers
function setupIPCHandlers() {
  ipcMain.handle('get-settings', () => store.getSettings());

  ipcMain.handle('update-settings', (_event, partial) => {
    const updated = store.updateSettings(partial);
    if (partial.hotkey !== undefined || partial.hotkeyMode !== undefined) {
      registerGlobalHotkey(updated.hotkey);
    }
    if (typeof partial.openAtLogin === 'boolean') {
      setLaunchAtLogin(partial.openAtLogin);
    }
    if (
      partial.activePresetId !== undefined ||
      partial.hotkey !== undefined ||
      partial.openAtLogin !== undefined ||
      partial.activeProfileId !== undefined
    ) {
      updateTrayMenu();
    } else {
      scheduleTrayMenuUpdate();
    }
    hudWindow?.webContents.send('settings-changed', updated);
    settingsWindow?.webContents.send('settings-changed', updated);
    return updated;
  });

  ipcMain.handle('set-hotkey', (_event, newHotkey: string) => {
    const regResult = registerGlobalHotkey(newHotkey);
    if (regResult.success) {
      const normalized = isModifierHotkey(newHotkey)
        ? newHotkey.trim()
        : newHotkey
            .replace(/Option/gi, 'Alt')
            .replace(/Cmd/gi, 'CommandOrControl')
            .replace(/Ctrl/gi, 'Control')
            .trim();
      const updated = store.updateSettings({ hotkey: normalized });
      updateTrayMenu();
      hudWindow?.webContents.send('settings-changed', updated);
      settingsWindow?.webContents.send('settings-changed', updated);
      return { success: true, hotkey: normalized, settings: updated };
    }
    return { success: false, error: regResult.error };
  });

  ipcMain.on('start-recording-hotkey', () => {
    if (keylistenerProcess && keylistenerProcess.stdin?.writable) {
      keylistenerProcess.stdin.write(JSON.stringify({ cmd: 'start_recording' }) + '\n');
    }
  });

  ipcMain.on('stop-recording-hotkey', () => {
    if (keylistenerProcess && keylistenerProcess.stdin?.writable) {
      keylistenerProcess.stdin.write(JSON.stringify({ cmd: 'stop_recording' }) + '\n');
    }
  });

  // Multi-Account Vault & Workspace Profiles
  ipcMain.handle('upsert-account', (_event, account: ProviderAccount, secret?: string) => {
    const updated = store.upsertAccount(account, secret);
    settingsWindow?.webContents.send('settings-changed', updated);
    return updated;
  });

  ipcMain.handle('delete-account', (_event, id: string) => {
    const updated = store.deleteAccount(id);
    settingsWindow?.webContents.send('settings-changed', updated);
    return updated;
  });

  ipcMain.handle('test-account', async (_event, id: string) => {
    const settings = store.getSettings();
    const acct = settings.accounts.find((a) => a.id === id);
    if (!acct) return { success: false, message: 'Account not found.' };
    const overlay = buildSettingsForAccount(settings, acct, store.getAccountSecret(acct.id), 'stt');
    return await testProviderConnection(acct.provider, overlay);
  });

  ipcMain.handle('get-account-health', () => accountHealth.getSnapshot());
  ipcMain.handle('is-keychain-available', () => store.secrets.isKeychainAvailable());

  ipcMain.handle('apply-profile', (_event, profileId: string) => {
    const updated = store.applyProfile(profileId);
    updateTrayMenu();
    hudWindow?.webContents.send('settings-changed', updated);
    settingsWindow?.webContents.send('settings-changed', updated);
    return updated;
  });

  ipcMain.handle('test-provider', async (_event, provider) => {
    return await testProviderConnection(provider, store.getSettings());
  });

  ipcMain.handle('has-env-gateway-key', () => hasEnvGatewayApiKey());

  ipcMain.handle('get-history', () => store.getHistory());
  ipcMain.handle('clear-history', () => {
    store.clearHistory();
    updateTrayMenu();
  });
  ipcMain.handle('delete-history-record', (_event, id) => {
    store.deleteHistoryRecord(id);
    updateTrayMenu();
  });

  // Re-process an existing dictation's raw transcript through a different preset
  ipcMain.handle('reprocess-dictation', async (_event, recordId: string, presetId: string) => {
    try {
      const settings = store.getSettings();
      const record = store.getHistory().find((r) => r.id === recordId);
      if (!record) return { success: false, error: 'Dictation record not found.' };
      const preset = settings.presets.find((p) => p.id === presetId);
      if (!preset) return { success: false, error: 'Preset not found.' };

      let text = record.rawTranscript;
      if (preset.id !== 'raw') {
        const llmSettings = resolveLlmSettings(settings);
        if (llmSettings.activeLlmProvider !== 'none') {
          const llmRes = await processWithLLM(record.rawTranscript, preset, llmSettings);
          text = llmRes.text.trim() || cleanSpeechLocally(record.rawTranscript);
        } else {
          text = cleanSpeechLocally(record.rawTranscript);
        }
      }
      text = applyVocabularyAndSnippets(text, settings.vocabulary, settings.snippets);
      clipboard.writeText(text);
      return { success: true, text };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Re-processing failed' };
    }
  });

  // Failed-Audio Recovery Queue
  ipcMain.handle('get-failed-audios', () => store.getFailedAudios());

  ipcMain.handle('retry-failed-audio', async (_event, id: string, overrideAccountId?: string) => {
    const loaded = store.readFailedAudioBuffer(id);
    if (!loaded) return { success: false, error: 'Saved audio file not found.' };
    try {
      const result = await runDictationPipeline({
        audioBuffer: loaded.buffer,
        mimeType: loaded.record.mimeType,
        durationSeconds: loaded.record.durationSeconds,
        jobToken: recordingToken,
        jobTarget: { app: loaded.record.targetApp || null, pid: 0, bundleId: null },
        overrideAccountId,
        skipPaste: true,
        saveOnFailure: false,
      });
      store.removeFailedAudio(id);
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.webContents.send('failed-audio-updated', store.getFailedAudios());
      }
      return { success: true, text: result.text };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Retry failed' };
    }
  });

  ipcMain.handle('dismiss-failed-audio', (_event, id: string) => {
    store.removeFailedAudio(id);
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('failed-audio-updated', store.getFailedAudios());
    }
  });

  ipcMain.handle('copy-text', (_event, text: string) => {
    if (typeof text !== 'string') return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('get-usage-stats', () => store.getUsageStats());
  ipcMain.handle('reset-usage-stats', () => {
    const updated = store.resetUsageStats();
    updateTrayMenu();
    return updated;
  });

  ipcMain.handle('check-accessibility', () => injector.checkAccessibilityPermission());
  ipcMain.handle('open-accessibility-settings', () => injector.openAccessibilitySettings());
  ipcMain.handle('get-project-dir', () => resolveProjectDir());
  ipcMain.handle('open-project-folder', () => { void shell.openPath(resolveProjectDir()); });
  ipcMain.handle('open-in-editor', () => { openDirInEditor(resolveProjectDir()); });

  ipcMain.on('trigger-toggle-recording', () => toggleRecording());
  ipcMain.on('trigger-cancel-recording', () => cancelRecording());

  ipcMain.on('recording-error', (_event, message: string) => {
    isRecording = false;
    hudWantsRecording = false;
    hudStartPayload = {};
    latestLiveCaption = '';
    recordingToken += 1;
    const token = recordingToken;
    activeRecordingTarget = null;
    if (activeLiveSession) {
      activeLiveSession.cancel();
      activeLiveSession = null;
    }
    liveFinishPromise = null;
    if (recordingTimer) {
      clearInterval(recordingTimer);
      recordingTimer = null;
    }
    const text = (message || 'Recording failed').slice(0, 140);
    setHUDState({ status: 'error', message: text });
    scheduleHUDIdle(3200, token);
    updateTrayMenu();
  });

  ipcMain.on('stream-audio-chunk', (_event, pcm16Buffer: ArrayBuffer) => {
    if (isRecording && activeLiveSession && pcm16Buffer && pcm16Buffer.byteLength > 0) {
      activeLiveSession.pushPcmChunk(Buffer.from(pcm16Buffer));
    }
  });

  ipcMain.on('finish-live-audio', () => {
    if (!activeLiveSession || liveFinishPromise) return;
    const pending = activeLiveSession.finish(4500);
    pending.catch(() => {});
    liveFinishPromise = pending;
  });

  ipcMain.handle('process-audio', async (_event, arrayBuffer: ArrayBuffer, mimeType: string, durationSeconds: number) => {
    const jobToken = recordingToken;
    const jobTarget = activeRecordingTarget || injector.snapshotTarget();
    const audioBuffer = Buffer.from(arrayBuffer);
    const liveSession = activeLiveSession;
    const pendingFinish = liveFinishPromise;
    activeLiveSession = null;
    liveFinishPromise = null;
    activeRecordingTarget = null;
    latestLiveCaption = '';

    const canUpdateHUD = () => !isRecording && recordingToken === jobToken;

    if (audioBuffer.length < 300) {
      liveSession?.cancel();
      pendingFinish?.catch(() => {});
      if (canUpdateHUD()) {
        setHUDState({ status: 'error', message: 'Recording too short or empty.' });
        scheduleHUDIdle(2500, jobToken);
      }
      return;
    }

    try {
      await runDictationPipeline({
        audioBuffer,
        mimeType,
        durationSeconds,
        jobToken,
        jobTarget,
        liveSession,
        pendingFinish,
      });
    } catch (err: any) {
      console.error('Audio processing failed:', err);
      const message = err?.message || 'Processing failed';
      if (canUpdateHUD()) {
        setHUDState({ status: 'error', message: message.slice(0, 120) });
        scheduleHUDIdle(3500, jobToken);
      }
    }
  });
}

// App Initialization
app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    app.dock?.hide();
  }

  tray = new Tray(createTrayIcon());
  tray.setToolTip('OpenHandy — Universal Speech-to-Text & AI');
  tray.on('click', () => openSettingsWindow('general'));
  tray.on('right-click', () => tray?.popUpContextMenu());

  injector.setNativePaste((target) => requestNativePaste(target));

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media';
  });

  if (process.platform === 'darwin') {
    systemPreferences.askForMediaAccess('microphone').catch(() => {});
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
  }

  updateTrayMenu();
  createHUDWindow();
  setupIPCHandlers();
  registerGlobalHotkey();
  initNativeKeyListener();
  initPasteDaemon();

  const settings = store.getSettings();
  setLaunchAtLogin(settings.openAtLogin ?? true);

  const hasCustomConfigured = Boolean(
    settings.custom.apiKey.trim() ||
    (settings.custom.baseUrl.trim() && settings.custom.baseUrl.trim() !== DEFAULT_SETTINGS.custom.baseUrl) ||
    settings.activeSttProvider === 'custom'
  );
  const hasAnyAccount = settings.accounts.some((a) => a.enabled && a.hasSecret);
  const hasAnyKey = Boolean(
    hasAnyAccount ||
    settings.azure.apiKey.trim() ||
    settings.groq.apiKey.trim() ||
    settings.openai.apiKey.trim() ||
    settings.gemini.apiKey.trim() ||
    settings.anthropic.apiKey.trim() ||
    settings.deepgram.apiKey.trim() ||
    gatewayApiKey(settings.vercel.apiKey) ||
    settings.openrouter.apiKey.trim() ||
    settings.cloudflare?.apiToken.trim() ||
    hasCustomConfigured
  );

  if (!hasAnyKey) {
    setTimeout(() => openSettingsWindow('providers'), 600);
  }
});

app.on('activate', () => openSettingsWindow('general'));

app.on('before-quit', () => {
  isQuitting = true;
  clearHUDDismissTimer();
  if (recordingTimer) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }
  if (trayRebuildTimer) {
    clearTimeout(trayRebuildTimer);
    trayRebuildTimer = null;
  }
  if (activeLiveSession) {
    activeLiveSession.cancel();
    activeLiveSession = null;
  }
  store.flushSync();
  try { keylistenerProcess?.kill(); } catch (_) {}
  try { pasteDaemonProcess?.kill(); } catch (_) {}
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  try { keylistenerProcess?.kill(); } catch (_) {}
  try { pasteDaemonProcess?.kill(); } catch (_) {}
});

app.on('window-all-closed', () => {});
process.on('SIGTERM', () => app.quit());
process.on('SIGINT', () => app.quit());
