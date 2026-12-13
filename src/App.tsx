import { useEffect } from 'react';
import { OnboardingScreen } from './components/OnboardingScreen.tsx';
import { useAppStore } from './store/appStore.ts';

export function App() {
  const appName = useAppStore((state) => state.appName);
  const status = useAppStore((state) => state.status);
  const vaultState = useAppStore((state) => state.vaultState);
  const repoLabel = useAppStore((state) => state.repoLabel);
  const deviceId = useAppStore((state) => state.deviceId);
  const queuedCount = useAppStore((state) => state.queuedCount);
  const onboardingMode = useAppStore((state) => state.onboardingMode);
  const vaultError = useAppStore((state) => state.vaultError);
  const hydrateFromVault = useAppStore((state) => state.hydrateFromVault);
  const resetDeviceVault = useAppStore((state) => state.resetDeviceVault);

  useEffect(() => {
    void hydrateFromVault();
  }, [hydrateFromVault]);

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1 className="app-title">{appName}</h1>
        <p className="app-subtitle">3D Life-Graph &amp; Task Compass</p>
        <span className="app-status">
          Status: {status} · Vault: {vaultState}
        </span>
      </header>

      {vaultError ? (
        <div className="alert-error" role="alert">
          {vaultError}
        </div>
      ) : null}

      {vaultState === 'loading' ? (
        <section className="card">
          <p className="card-description">Checking local encrypted vault…</p>
        </section>
      ) : null}

      {vaultState === 'onboarding' ? <OnboardingScreen /> : null}

      {vaultState === 'ready' ? (
        <section className="card vault-ready-card" aria-label="Vault Connected">
          <div className="ready-header">
            <h2 className="card-title">Vault Ready</h2>
            {onboardingMode ? (
              <span className="badge">
                {onboardingMode === 'initialized' ? 'New Vault Initialized' : 'Existing Vault Unlocked'}
              </span>
            ) : null}
          </div>

          <dl className="vault-meta">
            <div>
              <dt>Data Repository</dt>
              <dd>{repoLabel ?? '—'}</dd>
            </div>
            <div>
              <dt>Device ID</dt>
              <dd>{deviceId ?? '—'}</dd>
            </div>
            <div>
              <dt>Offline Inbox Queue</dt>
              <dd>{queuedCount} pending</dd>
            </div>
          </dl>

          <button
            type="button"
            className="btn-secondary"
            onClick={() => void resetDeviceVault()}
          >
            Reset Local Device Vault
          </button>
        </section>
      ) : null}
    </main>
  );
}

export default App;
