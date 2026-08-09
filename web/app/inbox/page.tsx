import Link from 'next/link';
import { getActionableVerdicts } from '@/lib/data';
import type { ActionableVerdict } from '@/lib/data';
import type { Verdict } from '@/lib/types';

// Reads .sentinel/audit.jsonl at request time — must not be prerendered, or a
// decision made in the dashboard would not appear until the next build.
export const dynamic = 'force-dynamic';

/**
 * Drift inbox — Person C.
 *
 * Reads real pending verdicts from `.sentinel/audit.jsonl` via lib/data.ts.
 *
 * Note the asymmetry: a regression is shown but is NOT actionable. It carries no
 * proposed diff because the fix belongs in the code, not the test. Do not add an
 * approve button to those rows.
 */

function KindBadge({ kind }: { kind: Verdict['kind'] }) {
  if (kind === 'intentional_change') {
    return (
      <span className="badge badge-accent" data-testid="verdict-kind">
        intentional change
      </span>
    );
  }
  return (
    <span className="badge badge-danger" data-testid="verdict-kind">
      regression
    </span>
  );
}

function VerdictRow({ verdict }: { verdict: ActionableVerdict }) {
  const actionable = verdict.kind === 'intentional_change';
  const lowConfidence = actionable && verdict.confidence < 0.6;
  const awaitingSecond = verdict.humanDecision === 'awaiting_second_approval';

  const body = (
    <div className="panel" data-testid="verdict-row">
      <div className="spread">
        <div className="row">
          <KindBadge kind={verdict.kind} />
          {verdict.acId ? (
            <span className="badge badge-muted mono">{verdict.acId}</span>
          ) : (
            <span className="badge badge-muted">no criterion</span>
          )}
          {lowConfidence && (
            <span className="badge badge-warn" data-testid="low-confidence">
              low confidence {Math.round(verdict.confidence * 100)}%
            </span>
          )}
          {awaitingSecond && (
            <span className="badge badge-warn" data-testid="awaiting-second-approval">
              1 of 2 · needs a second approver
            </span>
          )}
        </div>
        <span className="small muted mono">{verdict.id}</span>
      </div>

      <p style={{ margin: '12px 0 4px', fontWeight: 500 }}>{verdict.failure.testName}</p>
      <p className="small muted mono" style={{ margin: 0 }}>
        {verdict.failure.testFile}
      </p>
      <p className="small muted" style={{ margin: '10px 0 0' }}>
        {verdict.reasoning}
      </p>

      {awaitingSecond && (
        <p className="small" style={{ margin: '10px 0 0', color: 'var(--warn)' }}>
          Approved by <strong>{verdict.firstApprovedBy}</strong> — a second, different approver is
          required before this is ratified.
        </p>
      )}

      {!actionable && (
        <p className="small" style={{ margin: '10px 0 0', color: 'var(--danger)' }}>
          Not actionable — no criterion authorises this. Fix the code, not the test.
        </p>
      )}
    </div>
  );

  // Only an authorised change leads anywhere: there is nothing to ratify otherwise.
  return actionable ? (
    <Link href={`/inbox/${verdict.id}`} style={{ color: 'inherit' }}>
      {body}
    </Link>
  ) : (
    body
  );
}

export default function InboxPage() {
  const pendingVerdicts = getActionableVerdicts();

  if (pendingVerdicts.length === 0) {
    return (
      <div className="empty">
        <p style={{ fontSize: 18, margin: '0 0 4px' }}>No pending decisions</p>
        <p className="small" style={{ margin: 0 }}>
          Every classified failure has been ratified.
        </p>
      </div>
    );
  }

  return (
    <div className="stack">
      <div>
        <h1 style={{ margin: '0 0 4px' }}>Drift inbox</h1>
        <p className="muted" style={{ margin: 0 }}>
          {pendingVerdicts.length} verdict{pendingVerdicts.length === 1 ? '' : 's'} awaiting review.
        </p>
      </div>

      {pendingVerdicts.map((verdict) => (
        <VerdictRow key={verdict.id} verdict={verdict} />
      ))}
    </div>
  );
}
