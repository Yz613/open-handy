import { contextBridge, ipcRenderer } from 'electron';
import {
  AppSettings,
  HUDState,
  DictationRecord,
  UsageStats,
  ProviderAccount,
  FailedAudioRecord,
} from './providers/types';

export interface StartRecordingPayload {
  liveStream?: boolean;
  deviceId?: string;
  compressRestAudio?: boolean;
}

export const electronAPI = {
  // Settings
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('get-settings'),
  updateSettings: (settings: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('update-settings', settings),
  setHotkey: (hotkey: string): Promise<{ success: boolean; error?: string; hotkey?: string; settings?: AppSettings }> =>
    ipcRenderer.invoke('set-hotkey', hotkey),
  startRecordingHotkey: () => ipcRenderer.send('start-recording-hotkey'),
  stopRecordingHotkey: () => ipcRenderer.send('stop-recording-hotkey'),
  onNativeKeyRecorded: (callback: (data: { key: string; display: string; isModifier: boolean }) => void) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('native-key-recorded', handler);
    return () => { ipcRenderer.removeListener('native-key-recorded', handler); };
  },

  // Multi-Account Vault & Workspace Profiles
  upsertAccount: (account: ProviderAccount, secret?: string): Promise<AppSettings> =>
    ipcRenderer.invoke('upsert-account', account, secret),
  deleteAccount: (id: string): Promise<AppSettings> =>
    ipcRenderer.invoke('delete-account', id),
  testAccount: (id: string): Promise<{ success: boolean; message: string }> =>
    ipcRenderer.invoke('test-account', id),
  getAccountHealth: (): Promise<Record<string, { remainingSeconds: number; reason: string }>> =>
    ipcRenderer.invoke('get-account-health'),
  isKeychainAvailable: (): Promise<boolean> =>
    ipcRenderer.invoke('is-keychain-available'),
  applyProfile: (profileId: string): Promise<AppSettings> =>
    ipcRenderer.invoke('apply-profile', profileId),

  // Connection testing & environment status
  testProvider: (provider: string): Promise<{ success: boolean; message: string }> =>
    ipcRenderer.invoke('test-provider', provider),
  hasEnvGatewayKey: (): Promise<boolean> => ipcRenderer.invoke('has-env-gateway-key'),

  // History & Re-processing
  getHistory: (): Promise<DictationRecord[]> => ipcRenderer.invoke('get-history'),
  clearHistory: (): Promise<void> => ipcRenderer.invoke('clear-history'),
  deleteHistoryRecord: (id: string): Promise<void> => ipcRenderer.invoke('delete-history-record', id),
  reprocessDictation: (recordId: string, presetId: string): Promise<{ success: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('reprocess-dictation', recordId, presetId),

  // Failed-Audio Recovery Queue
  getFailedAudios: (): Promise<FailedAudioRecord[]> => ipcRenderer.invoke('get-failed-audios'),
  retryFailedAudio: (id: string, overrideAccountId?: string): Promise<{ success: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('retry-failed-audio', id, overrideAccountId),
  dismissFailedAudio: (id: string): Promise<void> => ipcRenderer.invoke('dismiss-failed-audio', id),

  // Clipboard helper
  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke('copy-text', text),

  // Usage stats
  getUsageStats: (): Promise<UsageStats> => ipcRenderer.invoke('get-usage-stats'),
  resetUsageStats: (): Promise<UsageStats> => ipcRenderer.invoke('reset-usage-stats'),

  // Accessibility
  checkAccessibility: (): Promise<boolean> => ipcRenderer.invoke('check-accessibility'),
  openAccessibilitySettings: (): Promise<void> => ipcRenderer.invoke('open-accessibility-settings'),

  // Developer & Project editing
  getProjectDir: (): Promise<string> => ipcRenderer.invoke('get-project-dir'),
  openProjectFolder: (): Promise<void> => ipcRenderer.invoke('open-project-folder'),
  openInEditor: (): Promise<void> => ipcRenderer.invoke('open-in-editor'),

  // Dictation flow
  sendAudioChunk: (arrayBuffer: ArrayBuffer, mimeType: string, durationSeconds: number): Promise<void> =>
    ipcRenderer.invoke('process-audio', arrayBuffer, mimeType, durationSeconds),

  sendLiveAudioChunk: (pcm16Buffer: ArrayBuffer) => {
    ipcRenderer.send('stream-audio-chunk', pcm16Buffer);
  },

  finishLiveAudio: () => {
    ipcRenderer.send('finish-live-audio');
  },

  // Manual Triggers
  triggerToggleRecording: () => {
    ipcRenderer.send('trigger-toggle-recording');
  },

  triggerCancelRecording: () => {
    ipcRenderer.send('trigger-cancel-recording');
  },

  reportRecordingError: (message: string) => {
    ipcRenderer.send('recording-error', message);
  },

  // Listeners from Main to Renderer
  onStartRecording: (callback: (payload?: StartRecordingPayload) => void) => {
    const handler = (_event: any, payload?: StartRecordingPayload) => callback(payload);
    ipcRenderer.on('start-recording', handler);
    return () => { ipcRenderer.removeListener('start-recording', handler); };
  },

  onStopRecording: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('stop-recording', handler);
    return () => { ipcRenderer.removeListener('stop-recording', handler); };
  },

  onCancelRecording: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('cancel-recording', handler);
    return () => { ipcRenderer.removeListener('cancel-recording', handler); };
  },

  onHUDStateChange: (callback: (state: HUDState) => void) => {
    const handler = (_event: any, state: HUDState) => callback(state);
    ipcRenderer.on('hud-state-change', handler);
    return () => { ipcRenderer.removeListener('hud-state-change', handler); };
  },

  onSettingsChanged: (callback: (settings: AppSettings) => void) => {
    const handler = (_event: any, s: AppSettings) => callback(s);
    ipcRenderer.on('settings-changed', handler);
    return () => { ipcRenderer.removeListener('settings-changed', handler); };
  },

  onSwitchTab: (callback: (tab: string) => void) => {
    const handler = (_event: any, tab: string) => callback(tab);
    ipcRenderer.on('switch-tab', handler);
    return () => { ipcRenderer.removeListener('switch-tab', handler); };
  },

  onUsageUpdated: (callback: (stats: UsageStats) => void) => {
    const handler = (_event: any, stats: UsageStats) => callback(stats);
    ipcRenderer.on('usage-updated', handler);
    return () => { ipcRenderer.removeListener('usage-updated', handler); };
  },

  onHistoryUpdated: (callback: (record: DictationRecord) => void) => {
    const handler = (_event: any, record: DictationRecord) => callback(record);
    ipcRenderer.on('history-updated', handler);
    return () => { ipcRenderer.removeListener('history-updated', handler); };
  },

  onFailedAudioUpdated: (callback: (items: FailedAudioRecord[]) => void) => {
    const handler = (_event: any, items: FailedAudioRecord[]) => callback(items);
    ipcRenderer.on('failed-audio-updated', handler);
    return () => { ipcRenderer.removeListener('failed-audio-updated', handler); };
  },
};

export type ElectronAPI = typeof electronAPI;

contextBridge.exposeInMainWorld('electronAPI', electronAPI);

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
