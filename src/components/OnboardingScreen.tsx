import { useState, type FormEvent } from 'react';
import {
  MIN_PASSPHRASE_LENGTH,
  completeDeviceOnboarding,
  validateOnboardingInput,
} from '../sync/index.ts';
import { defaultLocalVault, useAppStore } from '../store/appStore.ts';

export function OnboardingScreen() {
  const markOnboarded = useAppStore((state) => state.markOnboarded);
  const setStatus = useAppStore((state) => state.setStatus);

  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [pat, setPat] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);

    const validation = validateOnboardingInput(
      {
        repoUrl,
        branch,
        pat,
        passphrase,
        confirmPassphrase,
        llmApiKey,
      },
      { requireConfirmation: true },
    );

    if (!validation.valid) {
      setFieldErrors(validation.errors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    setStatus('syncing');

    try {
      const result = await completeDeviceOnboarding(
        {
          repoUrl,
          branch,
          pat,
          passphrase,
          confirmPassphrase,
          llmApiKey,
        },
        { vault: defaultLocalVault },
      );

      const hasLlmApiKey = Boolean(llmApiKey.trim());

      setPat('');
      setPassphrase('');
      setConfirmPassphrase('');
      setLlmApiKey('');

      markOnboarded({
        repoLabel: `${result.repo.owner}/${result.repo.name}`,
        deviceId: result.settings.deviceId,
        mode: result.mode,
        queuedCount: result.queuedCount,
        hasLlmApiKey,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Failed to connect device vault.',
      );
    } finally {
      setSubmitting(false);
      setStatus('ready');
    }
  }

  return (
    <section className="card onboarding-card" aria-labelledby="onboarding-heading">
      <h2 id="onboarding-heading" className="card-title">
        Connect Device Vault
      </h2>
      <p className="card-description">
        Your data stays encrypted on-device with AES-GCM-256. Credentials and your
        non-extractable vault key are stored locally in IndexedDB only.
      </p>

      <form className="onboarding-form" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label htmlFor="repoUrl">Private Data Repository</label>
          <input
            id="repoUrl"
            name="repoUrl"
            type="text"
            placeholder="https://github.com/ABACoder-bit/xTracker_Data"
            autoComplete="off"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            disabled={submitting}
          />
          {fieldErrors.repoUrl ? (
            <p className="field-error">{fieldErrors.repoUrl}</p>
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="branch">Branch (optional)</label>
          <input
            id="branch"
            name="branch"
            type="text"
            placeholder="main (defaults to repository default branch)"
            autoComplete="off"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="field">
          <label htmlFor="pat">Fine-Grained Personal Access Token</label>
          <input
            id="pat"
            name="pat"
            type="password"
            placeholder="Scoped strictly to your private data repo"
            autoComplete="off"
            value={pat}
            onChange={(e) => setPat(e.target.value)}
            disabled={submitting}
          />
          <details className="field-help">
            <summary>How to create a GitHub Fine-Grained PAT</summary>
            <p>
              GitHub → Settings → Developer settings → Personal access tokens → Fine-grained
              tokens → Generate new token → Only select <code>xTracker_Data</code> →
              Repository permissions: <strong>Contents: Read and write</strong> (Metadata:
              Read-only auto-selected).
            </p>
          </details>
          {fieldErrors.pat ? <p className="field-error">{fieldErrors.pat}</p> : null}
        </div>

        <div className="field">
          <label htmlFor="passphrase">
            Master Passphrase (min {MIN_PASSPHRASE_LENGTH} characters)
          </label>
          <input
            id="passphrase"
            name="passphrase"
            type="password"
            placeholder="Never saved to disk; derives non-extractable key"
            autoComplete="new-password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            disabled={submitting}
          />
          <p className="muted-note" style={{ margin: '0.2rem 0 0' }}>
            First device: choose and save this passphrase—it encrypts your vault.
            Additional devices: enter the same passphrase to unlock.
          </p>
          {fieldErrors.passphrase ? (
            <p className="field-error">{fieldErrors.passphrase}</p>
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="confirmPassphrase">Confirm Master Passphrase</label>
          <input
            id="confirmPassphrase"
            name="confirmPassphrase"
            type="password"
            placeholder="Re-enter master passphrase"
            autoComplete="new-password"
            value={confirmPassphrase}
            onChange={(e) => setConfirmPassphrase(e.target.value)}
            disabled={submitting}
          />
          {fieldErrors.confirmPassphrase ? (
            <p className="field-error">{fieldErrors.confirmPassphrase}</p>
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="llmApiKey">Gemini API Key (optional — for AI triage)</label>
          <input
            id="llmApiKey"
            name="llmApiKey"
            type="password"
            placeholder="Leave blank for 100% local zero-LLM mode"
            autoComplete="off"
            value={llmApiKey}
            onChange={(e) => setLlmApiKey(e.target.value)}
            disabled={submitting}
          />
        </div>

        {submitError ? (
          <div className="alert-error" role="alert">
            {submitError}
          </div>
        ) : null}

        <button className="btn-primary" type="submit" disabled={submitting}>
          {submitting ? 'Deriving Vault Key & Verifying Repo…' : 'Unlock or Initialize Vault'}
        </button>
      </form>
    </section>
  );
}
