import { create } from 'zustand';
import { createLocalVault, type LocalVault } from '../vault/index.ts';

export type AppStatus = 'ready' | 'syncing';
export type VaultState = 'loading' | 'onboarding' | 'ready';
export type OnboardingMode = 'initialized' | 'unlocked';

interface AppState {
  appName: string;
  status: AppStatus;
  vaultState: VaultState;
  repoLabel: string | null;
  deviceId: string | null;
  queuedCount: number;
  onboardingMode: OnboardingMode | null;
  vaultError: string | null;
  setStatus: (status: AppStatus) => void;
  hydrateFromVault: (vault?: LocalVault) => Promise<void>;
  markOnboarded: (info: {
    repoLabel: string;
    deviceId: string;
    mode: OnboardingMode;
    queuedCount?: number;
  }) => void;
  resetDeviceVault: (vault?: LocalVault) => Promise<void>;
}

export const defaultLocalVault = createLocalVault();

export const useAppStore = create<AppState>((set) => ({
  appName: 'xTracker',
  status: 'ready',
  vaultState: 'loading',
  repoLabel: null,
  deviceId: null,
  queuedCount: 0,
  onboardingMode: null,
  vaultError: null,

  setStatus: (status) => set({ status }),

  hydrateFromVault: async (vault = defaultLocalVault) => {
    set({ vaultState: 'loading', vaultError: null });
    try {
      const [keyRecord, credentials, settings, queuedCount] = await Promise.all([
        vault.getVaultKey(),
        vault.getCredentials(),
        vault.getSettings(),
        vault.countQueuedCaptures(),
      ]);

      if (keyRecord && credentials) {
        set({
          vaultState: 'ready',
          repoLabel: `${credentials.repoOwner}/${credentials.repoName}`,
          deviceId: settings?.deviceId ?? null,
          queuedCount,
          vaultError: null,
        });
      } else {
        set({
          vaultState: 'onboarding',
          repoLabel: null,
          deviceId: settings?.deviceId ?? null,
          queuedCount,
          onboardingMode: null,
          vaultError: null,
        });
      }
    } catch (err) {
      set({
        vaultState: 'onboarding',
        vaultError:
          err instanceof Error ? err.message : 'Unable to read local vault storage.',
      });
    }
  },

  markOnboarded: (info) =>
    set({
      vaultState: 'ready',
      repoLabel: info.repoLabel,
      deviceId: info.deviceId,
      onboardingMode: info.mode,
      queuedCount: info.queuedCount ?? 0,
      vaultError: null,
    }),

  resetDeviceVault: async (vault = defaultLocalVault) => {
    await vault.clearAll();
    set({
      vaultState: 'onboarding',
      repoLabel: null,
      deviceId: null,
      queuedCount: 0,
      onboardingMode: null,
      vaultError: null,
    });
  },
}));
