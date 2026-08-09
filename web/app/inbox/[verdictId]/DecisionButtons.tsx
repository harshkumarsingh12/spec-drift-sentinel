'use client';

import { useEffect, useState } from 'react';

const STORAGE_KEY = 'sentinel.reviewerName';

/**
 * Approve / Reject, plus the reviewer identity that goes with a decision.
 *
 * This is a named identity, not authentication — there is no login. What it
 * enforces is that a decision always names a real, specific person instead of
 * the server's own OS account (which, on a shared deployment, is the same
 * string for every visitor and cannot answer "who approved this?").
 *
 * The name is remembered in localStorage purely for convenience across
 * verdicts in the same browser. It is not trust — the server does its own
 * validation of whatever is sent, including rejecting a second approval from
 * the same name (`firstApprovedBy`) even if this client-side check is bypassed
 * entirely, e.g. by calling the API directly.
 */
export default function DecisionButtons({
  verdictId,
  firstApprovedBy,
}: {
  verdictId: string;
  /** The first approver's name, when this verdict has one approval and needs a second. */
  firstApprovedBy: string | null;
}) {
  const [reviewerName, setReviewerName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) setReviewerName(saved);
  }, []);

  const isSameAsFirstApprover =
    firstApprovedBy !== null &&
    reviewerName.trim().length > 0 &&
    reviewerName.trim().toLowerCase() === firstApprovedBy.trim().toLowerCase();

  async function decide(decision: 'approved' | 'rejected') {
    const name = reviewerName.trim();
    if (!name) {
      setError('Enter your name before approving or rejecting.');
      return;
    }

    setLoading(true);
    setError(null);
    window.localStorage.setItem(STORAGE_KEY, name);

    try {
      const response = await fetch(`/api/verdicts/${verdictId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reviewerName: name }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setError(body?.error ?? `Request failed (${response.status})`);
        setLoading(false);
        return;
      }

      window.location.href = '/inbox';
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
      setLoading(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div>
        <label htmlFor="reviewer-name" className="small muted" style={{ display: 'block', marginBottom: 4 }}>
          Your name
        </label>
        <input
          id="reviewer-name"
          data-testid="reviewer-name"
          type="text"
          value={reviewerName}
          onChange={(event) => {
            setReviewerName(event.target.value);
            setError(null);
          }}
          placeholder="Recorded in the audit log as the approver"
          disabled={loading}
          className="input"
        />
      </div>

      {firstApprovedBy && (
        <p className="small muted" style={{ margin: 0 }} data-testid="first-approver-note">
          Already approved by <strong>{firstApprovedBy}</strong>. A different person must give the
          second approval.
        </p>
      )}

      {isSameAsFirstApprover && (
        <p className="small" style={{ color: 'var(--warn)', margin: 0 }} data-testid="same-approver-warning">
          You already approved this. A second, different person is required — the server will
          reject this if you continue.
        </p>
      )}

      {error && (
        <p className="small" data-testid="decision-error" style={{ color: 'var(--danger)', margin: 0 }}>
          {error}
        </p>
      )}

      <div className="actions">
        <button
          className="btn"
          data-testid="approve-button"
          type="button"
          disabled={loading || !reviewerName.trim()}
          onClick={() => decide('approved')}
        >
          Approve
        </button>

        <button
          className="btn"
          data-testid="reject-button"
          type="button"
          disabled={loading || !reviewerName.trim()}
          onClick={() => decide('rejected')}
        >
          Reject
        </button>
      </div>
    </div>
  );
}
