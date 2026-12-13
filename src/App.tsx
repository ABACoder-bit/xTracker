import { useEffect } from 'react';
import { MergeTriagePanel } from './components/MergeTriagePanel.tsx';
import { OnboardingScreen } from './components/OnboardingScreen.tsx';
import { QuickCapturePanel } from './components/QuickCapturePanel.tsx';
import { WeekdayCompassPanel } from './components/WeekdayCompassPanel.tsx';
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
  const activeTab = useAppStore((state) => state.activeTab);
  const graph = useAppStore((state) => state.graph);
  const graphDirty = useAppStore((state) => state.graphDirty);
  const habitsDirty = useAppStore((state) => state.habitsDirty);
  const pendingInbox = useAppStore((state) => state.pendingInbox);
  const syncError = useAppStore((state) => state.syncError);
  const lastSyncedAt = useAppStore((state) => state.lastSyncedAt);
  const hydrateFromVault = useAppStore((state) => state.hydrateFromVault);
  const syncWorkspace = useAppStore((state) => state.syncWorkspace);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const resetDeviceVault = useAppStore((state) => state.resetDeviceVault);

  useEffect(() => {
    void hydrateFromVault();
  }, [hydrateFromVault]);

  useEffect(() => {
    if (vaultState === 'ready' && !graph) {
      void syncWorkspace();
    }
  }, [vaultState, graph, syncWorkspace]);

  const hasDirtyChanges = graphDirty || habitsDirty || queuedCount > 0;

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1 className="app-title">{appName}</h1>
        <p className="app-subtitle">3D Life-Graph &amp; Task Compass</p>
        <div className="status-row">
          <span className="app-status">
            Status: {status} · Vault: {vaultState}
          </span>
          {vaultState === 'ready' ? (
            <button
              type="button"
              className="btn-inline"
              disabled={status === 'syncing'}
              onClick={() => void syncWorkspace()}
            >
              {status === 'syncing'
                ? 'Syncing…'
                : hasDirtyChanges
                  ? 'Sync Pending'
                  : 'Sync Now'}
            </button>
          ) : null}
        </div>
      </header>

      {vaultError ? (
        <div className="alert-error" role="alert">
          {vaultError}
        </div>
      ) : null}

      {syncError ? (
        <div className="alert-error" role="alert">
          {syncError}
        </div>
      ) : null}

      {vaultState === 'loading' ? (
        <section className="card">
          <p className="card-description">Checking local encrypted vault…</p>
        </section>
      ) : null}

      {vaultState === 'onboarding' ? <OnboardingScreen /> : null}

      {vaultState === 'ready' ? (
        <>
          <nav className="tab-bar" aria-label="Primary daily flows">
            <button
              type="button"
              className={activeTab === 'compass' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('compass')}
            >
              Compass
            </button>
            <button
              type="button"
              className={activeTab === 'capture' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('capture')}
            >
              Brain Dump
            </button>
            <button
              type="button"
              className={activeTab === 'merge' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('merge')}
            >
              Merge ({pendingInbox.length})
            </button>
            <button
              type="button"
              className={activeTab === 'vault' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('vault')}
            >
              Vault
            </button>
          </nav>

          {activeTab === 'compass' ? <WeekdayCompassPanel /> : null}
          {activeTab === 'capture' ? <QuickCapturePanel /> : null}
          {activeTab === 'merge' ? <MergeTriagePanel /> : null}
          {activeTab === 'vault' ? (
            <section className="card vault-ready-card" aria-label="Vault Connected">
              <div className="ready-header">
                <h2 className="card-title">Vault Ready</h2>
                {onboardingMode ? (
                  <span className="badge">
                    {onboardingMode === 'initialized'
                      ? 'New Vault Initialized'
                      : 'Existing Vault Unlocked'}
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
                <div>
                  <dt>Local Cache State</dt>
                  <dd>
                    {graphDirty || habitsDirty ? 'Pending remote push' : 'Clean'}
                  </dd>
                </div>
                <div>
                  <dt>Last Synced</dt>
                  <dd>
                    {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Local only'}
                  </dd>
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
        </>
      ) : null}
    </main>
  );
}

export default App;
