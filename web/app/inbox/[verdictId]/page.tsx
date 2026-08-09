import Link from 'next/link';
import { notFound } from 'next/navigation';
import { findCriterion, findLatestEntry } from '@/lib/data';
import DecisionButtons from './DecisionButtons';

/**
 * Diff viewer — Person C. THE screen that matters.
 *
 * Approve / Reject are handled by the DecisionButtons client component.
 */

function DiffBlock({ diff }: { diff: string }) {
  return (
    <pre className="diff" data-testid="proposed-diff">
      {diff.split('\n').map((line, index) => {
        const cls = line.startsWith('+')
          ? 'diff-line diff-add'
          : line.startsWith('-')
            ? 'diff-line diff-del'
            : line.startsWith('@@') ||
                line.startsWith('---') ||
                line.startsWith('+++')
              ? 'diff-line diff-meta'
              : 'diff-line';

        return (
          <span className={cls} key={index}>
            {line || ' '}
          </span>
        );
      })}
    </pre>
  );
}

export default async function DiffViewerPage({
  params,
}: {
  params: Promise<{ verdictId: string }>;
}) {
  const { verdictId } = await params;

  // Read the raw audit entry, not the trimmed Verdict shape — the page needs
  // humanDecision to decide whether Approve/Reject should even be offered,
  // and a diff viewer that shows live buttons on an already-ratified verdict
  // is worse than showing none at all.
  const verdict = findLatestEntry(verdictId);

  if (!verdict) {
    notFound();
  }

  const criterion = findCriterion(verdict.acId);

  const isTerminal = verdict.humanDecision === 'approved' || verdict.humanDecision === 'rejected';
  const awaitingSecond = verdict.humanDecision === 'awaiting_second_approval';

  // Actionable means: an authorised change, not yet finally decided, that
  // actually has a proposal — AND whose citation still resolves. A criterion
  // can be renamed or removed from the spec after a verdict was classified;
  // if that happens, there is nothing left to ratify, whatever the stored
  // verdict once said. `awaiting_second_approval` is still actionable: a
  // second, different person can complete the approval or reject it outright.
  const isActionable =
    verdict.kind === 'intentional_change' &&
    !isTerminal &&
    Boolean(verdict.proposedDiff) &&
    Boolean(criterion);

  return (
    <div className="shell">
      <Link href="/inbox">← Back to inbox</Link>

      <h1 style={{ margin: '8px 0 4px' }}>
        {verdict.failure.testName}
      </h1>

      <p className="small muted mono" style={{ margin: 0 }}>
        {verdict.failure.testFile}
      </p>

      <div className="grid-2">
        <div className="panel">
          <p className="panel-title">Authorising criterion</p>

          {criterion ? (
            <div data-testid="criterion-text">
              <p style={{ margin: '0 0 8px', fontWeight: 500 }}>
                <span className="mono">{criterion.id}</span> —{' '}
                {criterion.title}
              </p>

              <p className="small muted" style={{ margin: 0 }}>
                {criterion.text}
              </p>

              <p
                className="small muted mono"
                style={{ margin: '12px 0 0' }}
              >
                {criterion.sourceFile}:{criterion.line}
              </p>
            </div>
          ) : verdict.acId ? (
            <p
              className="small"
              style={{ color: 'var(--danger)', margin: 0 }}
            >
              {verdict.acId} was cited at classification time but no longer exists in the
              specification. Nothing authorises this change now.
            </p>
          ) : (
            <p
              className="small"
              style={{ color: 'var(--danger)', margin: 0 }}
            >
              No criterion cited. Nothing authorises a change here.
            </p>
          )}
        </div>

        <div className="panel">
          <p className="panel-title">Proposed test change</p>

          {verdict.proposedDiff ? (
            <DiffBlock diff={verdict.proposedDiff} />
          ) : (
            <p className="small muted" style={{ margin: 0 }}>
              No diff proposed — this is a regression.
            </p>
          )}
        </div>
      </div>

      <div className="panel">
        <p className="panel-title">Classifier reasoning</p>

        <p style={{ margin: 0 }}>{verdict.reasoning}</p>

        <p className="small muted" style={{ margin: '12px 0 0' }}>
          {verdict.model} · confidence{' '}
          {Math.round(verdict.confidence * 100)}%
        </p>
      </div>

      {isTerminal && (
        <div
          className="panel"
          data-testid="decision-status"
          style={{
            borderColor:
              verdict.humanDecision === 'approved' ? 'var(--ok)' : 'var(--danger)',
          }}
        >
          <p style={{ margin: 0 }}>
            {verdict.humanDecision === 'approved' ? 'Approved' : 'Rejected'} by{' '}
            <strong>{verdict.decidedBy}</strong> at {verdict.timestamp}
          </p>
        </div>
      )}

      {awaitingSecond && (
        <div className="panel" data-testid="awaiting-second-approval" style={{ borderColor: 'var(--warn)' }}>
          <p style={{ margin: 0 }}>
            1 of 2 approvals recorded — approved by <strong>{verdict.decidedBy}</strong> at{' '}
            {verdict.timestamp}. Approving a proposed change requires a second, different person.
          </p>
        </div>
      )}

      {isActionable && (
        <DecisionButtons
          verdictId={verdict.verdictId}
          firstApprovedBy={awaitingSecond ? verdict.decidedBy : null}
        />
      )}
    </div>
  );
}
