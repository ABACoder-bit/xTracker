import { useState, type FormEvent } from 'react';
import { LIFE_DOMAINS, type LifeDomain } from '../engine/index.ts';
import { useAppStore } from '../store/appStore.ts';

const DOMAIN_LABELS: Record<LifeDomain, string> = {
  work_career: 'Work & Career',
  learning_skills: 'Learning & Skills',
  fun_projects: 'Fun & Tech Projects',
  health_fitness: 'Health & Fitness',
  social_relationships: 'Social & Relationships',
  admin_maintenance: 'Admin & Life Maintenance',
};

export function QuickCapturePanel() {
  const submitQuickCapture = useAppStore((state) => state.submitQuickCapture);
  const queuedCount = useAppStore((state) => state.queuedCount);
  const pendingInbox = useAppStore((state) => state.pendingInbox);
  const setActiveTab = useAppStore((state) => state.setActiveTab);

  const [rawText, setRawText] = useState('');
  const [suggestedDomain, setSuggestedDomain] = useState<LifeDomain | ''>('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setError(null);

    if (!rawText.trim()) {
      setError('Enter a thought, task, or idea to capture.');
      return;
    }

    setSaving(true);
    try {
      const result = await submitQuickCapture({
        rawText,
        ...(suggestedDomain ? { suggestedDomain } : {}),
      });
      setRawText('');
      setSuggestedDomain('');
      setNotice(
        result.status === 'synced'
          ? `Encrypted and saved to ${result.path}.`
          : `Offline: encrypted and queued locally (${result.path}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture item.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="capture-heading">
      <div className="ready-header">
        <h2 id="capture-heading" className="card-title">
          Quick Brain Dump
        </h2>
        <span className="badge">{pendingInbox.length} pending triage</span>
      </div>
      <p className="card-description">
        Capture a raw thought or task in seconds. It is encrypted on-device and appended
        to <code>/inbox/</code> (or queued offline if disconnected).
      </p>

      <form className="onboarding-form" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label htmlFor="capture-raw-text">Thought / Task / Idea</label>
          <textarea
            id="capture-raw-text"
            rows={4}
            placeholder="e.g., Renew passport before January or prototype 3D fog-of-war shader"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            disabled={saving}
          />
        </div>

        <div className="field">
          <label htmlFor="capture-domain">Suggested Domain (optional)</label>
          <select
            id="capture-domain"
            value={suggestedDomain}
            onChange={(e) => setSuggestedDomain(e.target.value as LifeDomain | '')}
            disabled={saving}
          >
            <option value="">Decide during triage</option>
            {LIFE_DOMAINS.map((domain) => (
              <option key={domain} value={domain}>
                {DOMAIN_LABELS[domain]}
              </option>
            ))}
          </select>
        </div>

        {error ? (
          <div className="alert-error" role="alert">
            {error}
          </div>
        ) : null}

        {notice ? (
          <div className="alert-success" role="status">
            {notice}
          </div>
        ) : null}

        <div className="action-row">
          <button className="btn-primary" type="submit" disabled={saving}>
            {saving ? 'Encrypting & Saving…' : 'Capture to Encrypted Inbox'}
          </button>
          {pendingInbox.length > 0 ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setActiveTab('merge')}
            >
              Triage Inbox ({pendingInbox.length})
            </button>
          ) : null}
        </div>
      </form>

      {queuedCount > 0 ? (
        <p className="muted-note">
          {queuedCount} encrypted capture(s) queued locally awaiting network flush.
        </p>
      ) : null}
    </section>
  );
}
