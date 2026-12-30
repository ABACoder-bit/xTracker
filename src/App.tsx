import { useEffect, useState, type FormEvent } from 'react';
import { Galaxy3DPanel } from './components/Galaxy3DPanel.tsx';
import { MergeTriagePanel } from './components/MergeTriagePanel.tsx';
import { OnboardingScreen } from './components/OnboardingScreen.tsx';
import { QuickCapturePanel } from './components/QuickCapturePanel.tsx';
import { RitualsPanel } from './components/RitualsPanel.tsx';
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
  const hasLlmApiKey = useAppStore((state) => state.hasLlmApiKey);
  const vaultError = useAppStore((state) => state.vaultError);
  const activeTab = useAppStore((state) => state.activeTab);
  const graph = useAppStore((state) => state.graph);
  const graphDirty = useAppStore((state) => state.graphDirty);
  const habitsDirty = useAppStore((state) => state.habitsDirty);
  const pendingInbox = useAppStore((state) => state.pendingInbox);
  const syncError = useAppStore((state) => state.syncError);
  const syncConflictDocs = useAppStore((state) => state.syncConflictDocs);
  const lastSyncedAt = useAppStore((state) => state.lastSyncedAt);
  const hydrateFromVault = useAppStore((state) => state.hydrateFromVault);
  const syncWorkspace = useAppStore((state) => state.syncWorkspace);
  const resolveSyncConflict = useAppStore((state) => state.resolveSyncConflict);
  const setActiveTab = useAppStore((state) => state.setActiveTab);
  const updateLlmApiKey = useAppStore((state) => state.updateLlmApiKey);
  const resetDeviceVault = useAppStore((state) => state.resetDeviceVault);

  const [llmKeyInput, setLlmKeyInput] = useState('');
  const [llmKeyBusy, setLlmKeyBusy] = useState(false);
  const [llmKeyNotice, setLlmKeyNotice] = useState<string | null>(null);
  const [llmKeyError, setLlmKeyError] = useState<string | null>(null);

  async function handleSaveLlmKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLlmKeyNotice(null);
    setLlmKeyError(null);
    if (!llmKeyInput.trim()) return;
    setLlmKeyBusy(true);
    try {
      await updateLlmApiKey(llmKeyInput);
      setLlmKeyInput('');
      setLlmKeyNotice('BYOK Gemini API key saved locally in IndexedDB.');
    } catch (err) {
      setLlmKeyError(
        err instanceof Error ? err.message : 'Failed to save BYOK Gemini API key.',
      );
    } finally {
      setLlmKeyBusy(false);
    }
  }

  async function handleRemoveLlmKey() {
    setLlmKeyNotice(null);
    setLlmKeyError(null);
    setLlmKeyBusy(true);
    try {
      await updateLlmApiKey('');
      setLlmKeyInput('');
      setLlmKeyNotice('BYOK Gemini API key removed from this device.');
    } catch (err) {
      setLlmKeyError(
        err instanceof Error ? err.message : 'Failed to remove BYOK Gemini API key.',
      );
    } finally {
      setLlmKeyBusy(false);
    }
  }

  function handleResetVault() {
    const warning = hasDirtyChanges
      ? 'This device has changes that are NOT on GitHub yet. Resetting deletes them permanently. Reset anyway?'
      : 'Remove the vault key, token and local copy from this device? Your encrypted data stays on GitHub.';
    if (window.confirm(warning)) void resetDeviceVault();
  }

  useEffect(() => {
    void hydrateFromVault();
  }, [hydrateFromVault]);

  useEffect(() => {
    if (vaultState === 'ready' && !graph) {
      void syncWorkspace();
    }
  }, [vaultState, graph, syncWorkspace]);

  useEffect(() => {
    if (vaultState !== 'ready' || typeof window === 'undefined') return;
    const handleOnline = () => {
      // Serialized on storeMutationChain so reconnect flushes never drop behind offline mutations
      void syncWorkspace();
    };
    // Coming back to the app (phone unlock, tab switch) pulls changes made on other devices.
    const handleVisible = () => {
      if (document.visibilityState === 'visible') void syncWorkspace();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [vaultState, syncWorkspace]);

  const hasDirtyChanges = graphDirty || habitsDirty || queuedCount > 0;
  const shellClass =
    vaultState === 'ready' && (activeTab === 'galaxy' || activeTab === 'rituals')
      ? 'app-shell wide'
      : 'app-shell';

  return (
    <main className={shellClass}>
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

      {vaultState === 'ready' && syncConflictDocs.length > 0 ? (
        <section className="card" aria-label="Resolve Sync Conflict">
          <h2 className="card-title">Sync Conflict Detected</h2>
          <p className="card-description" style={{ marginBottom: '0.85rem' }}>
            Remote updates diverged on{' '}
            {syncConflictDocs
              .map((doc) => (doc === 'graph' ? 'graph.enc.json' : 'habits.enc.json'))
              .join(' and ')}
            . Your PAT, vault key, and queued <code>/inbox/</code> captures remain safe.
          </p>
          <div className="action-row">
            <button
              type="button"
              className="btn-primary"
              disabled={status === 'syncing'}
              onClick={() => void resolveSyncConflict({ strategy: 'keep_remote' })}
            >
              Pull Latest Remote (Discard Local)
            </button>
            {graphDirty || habitsDirty ? (
              <button
                type="button"
                className="btn-secondary"
                disabled={status === 'syncing'}
                onClick={() => void resolveSyncConflict({ strategy: 'keep_local' })}
              >
                Force Push Local Changes
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {vaultState === 'loading' ? (
        <section className="card">
          <p className="card-description">Checking local encrypted vault…</p>
        </section>
      ) : null}

      {vaultState === 'onboarding' ? <OnboardingScreen /> : null}

      {vaultState === 'ready' ? (
        <>
          <nav className="tab-bar six-tabs" aria-label="Primary daily flows">
            <button
              type="button"
              className={activeTab === 'compass' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('compass')}
            >
              Compass
            </button>
            <button
              type="button"
              className={activeTab === 'galaxy' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('galaxy')}
            >
              Galaxy 3D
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
              className={activeTab === 'rituals' ? 'tab-btn active' : 'tab-btn'}
              onClick={() => setActiveTab('rituals')}
            >
              Rituals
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
          {activeTab === 'galaxy' ? <Galaxy3DPanel /> : null}
          {activeTab === 'capture' ? <QuickCapturePanel /> : null}
          {activeTab === 'merge' ? <MergeTriagePanel /> : null}
          {activeTab === 'rituals' ? <RitualsPanel /> : null}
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
                <div>
                  <dt>BYOK Gemini API Key</dt>
                  <dd>{hasLlmApiKey ? 'Configured (device only)' : 'Not configured'}</dd>
                </div>
              </dl>

              <form
                className="onboarding-form"
                onSubmit={handleSaveLlmKey}
                style={{ marginBottom: '1rem' }}
              >
                <div className="field">
                  <label htmlFor="vault-llm-key">
                    Optional BYOK Gemini API Key (stored locally in IndexedDB)
                  </label>
                  <input
                    id="vault-llm-key"
                    type="password"
                    placeholder={
                      hasLlmApiKey
                        ? 'Enter new key to replace…'
                        : 'Paste Gemini API key (optional)'
                    }
                    autoComplete="off"
                    value={llmKeyInput}
                    onChange={(e) => setLlmKeyInput(e.target.value)}
                    disabled={llmKeyBusy}
                  />
                </div>
                {llmKeyError ? (
                  <div className="alert-error" role="alert">
                    {llmKeyError}
                  </div>
                ) : null}
                {llmKeyNotice ? (
                  <div className="alert-success" role="status" style={{ marginBottom: 0 }}>
                    {llmKeyNotice}
                  </div>
                ) : null}
                <div className="action-row">
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={llmKeyBusy || !llmKeyInput.trim()}
                  >
                    {hasLlmApiKey ? 'Update Key' : 'Save Key'}
                  </button>
                  {hasLlmApiKey ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={llmKeyBusy}
                      onClick={() => void handleRemoveLlmKey()}
                    >
                      Remove Key
                    </button>
                  ) : null}
                </div>
              </form>

              <button
                type="button"
                className="btn-secondary"
                onClick={handleResetVault}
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
