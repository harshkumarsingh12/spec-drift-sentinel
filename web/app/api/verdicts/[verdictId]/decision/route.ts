import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { NextResponse } from 'next/server';

import { AUDIT_LOG_PATH, findCriterion, findLatestEntry, hashDiff } from '@/lib/data';
import type { AuditEntry, HumanDecision } from '@/lib/types';

/**
 * @covers AC-10
 *
 * Records a human decision on a proposed change — and, for approval
 * specifically, enforces that it takes two distinct people.
 *
 * Approving a proposed test update is the single highest-risk action in this
 * product: it is the moment a test would be rewritten on the strength of an
 * AI's classification. Rejecting carries no such risk — it only keeps the
 * status quo — so rejecting stays a one-step action; only approval requires
 * a second, different person.
 *
 * State machine for one verdict:
 *
 *   pending
 *     ├─ reject (anyone)        → rejected                    [terminal]
 *     └─ approve (Alice)        → awaiting_second_approval
 *                                    ├─ approve (Alice again) → 409
 *                                    ├─ approve (Bob)          → approved  [terminal]
 *                                    └─ reject (anyone)        → rejected  [terminal]
 *
 * `awaiting_second_approval` behaves exactly like `pending` everywhere else in
 * the product: nothing is applied, the proposal is still just a proposal.
 *
 * Rejecting is unconditional from any non-terminal state — it does not require
 * the verdict to be an authorised change, to still have a resolvable
 * criterion, or anything else the approval path checks. Blocking a change
 * needs no justification; only authorising one does.
 *
 * The two-approval record needs no new field. The audit log is append-only —
 * the first approval writes one row (`awaiting_second_approval`, decidedBy:
 * Alice), the second writes another (`approved`, decidedBy: Bob). Reading
 * both rows for a verdictId *is* "who approved and when, for both approvals."
 * The same-person check is just as cheap: when a verdict is
 * `awaiting_second_approval`, its current `decidedBy` already names the
 * person who must not be allowed to approve it again.
 *
 * Every check that matters happens inside `runExclusive`, atomically with the
 * write. Checking first and appending after — with an `await` in between —
 * is a race: two concurrent requests for the same verdict can both observe
 * the same state before either has written, and both append. The lock below
 * serialises everything after the read, so the check and the write happen as
 * one unit. This is also what makes "call the API directly and skip the UI"
 * safe: the enforcement lives here, not in what the browser happens to show.
 */

/**
 * A named identity, not authentication. Production would put a real
 * logged-in user here; what this route actually enforces is that a decision
 * always names a specific person, and that the same name cannot supply both
 * approvals — not that the name is cryptographically verified.
 */
function readReviewerName(body: unknown): string | null {
  const name = (body as { reviewerName?: unknown } | null)?.reviewerName;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 80) : null;
}

/** Case- and whitespace-insensitive, so "Alice" and " alice " are one person. */
function sameReviewer(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// Per-verdict queue. Node runs this handler's synchronous portions on a single
// thread, so chaining requests through a promise per verdictId is enough to
// make the read-check-write atomic with respect to other requests for the
// *same* verdict — the actual race this guards against. Different verdicts
// still run fully in parallel.
const verdictLocks = new Map<string, Promise<unknown>>();

function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = verdictLocks.get(key) ?? Promise.resolve();
  const result = previous.then(task, task);
  // Never let a rejection propagate into the lock chain itself, or every
  // request after a failed one would inherit that failure.
  verdictLocks.set(
    key,
    result.then(
      () => undefined,
      () => undefined,
    ),
  );
  return result;
}

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

function appendDecision(current: AuditEntry, humanDecision: HumanDecision, decidedBy: string) {
  const entry: AuditEntry = {
    verdictId: current.verdictId,
    acId: current.acId,
    kind: current.kind,
    confidence: current.confidence,
    reasoning: current.reasoning,
    failure: current.failure,
    model: current.model,
    proposedDiffHash: hashDiff(current.proposedDiff),
    proposedDiff: current.proposedDiff,
    humanDecision,
    decidedBy,
    timestamp: new Date().toISOString(),
  };

  mkdirSync(dirname(AUDIT_LOG_PATH), { recursive: true });
  appendFileSync(AUDIT_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf8');
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ verdictId: string }> },
) {
  const { verdictId } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, 'Request body must be valid JSON');
  }

  const decision = (body as { decision?: unknown } | null)?.decision as HumanDecision | undefined;
  if (decision !== 'approved' && decision !== 'rejected') {
    return fail(400, 'Decision must be approved or rejected');
  }

  const reviewerName = readReviewerName(body);
  if (!reviewerName) {
    return fail(400, 'reviewerName is required — record who is making this decision');
  }

  return runExclusive(verdictId, async () => {
    const current = findLatestEntry(verdictId);

    if (!current) {
      return fail(404, 'Verdict not found');
    }

    if (current.humanDecision === 'approved' || current.humanDecision === 'rejected') {
      return fail(409, `This verdict was already ${current.humanDecision}`);
    }

    // Rejecting is unconditional — a one-step action from either pending or
    // awaiting-second, regardless of kind, proposal, or whether the cited
    // criterion still resolves. Blocking a change needs no consensus and no
    // justification; the checks below exist to gate *authorising* a change,
    // and rejecting is never that.
    if (decision === 'rejected') {
      appendDecision(current, 'rejected', reviewerName);
      return NextResponse.json({ ok: true, status: 'rejected' });
    }

    // decision === 'approved' from here on — everything below gates approval
    // specifically. Re-validate at the moment of ratification, not just at
    // classification time: the spec can change between when a verdict was
    // proposed and when a human acts on it, so if the cited criterion no
    // longer exists, or the verdict was never an authorised change in the
    // first place, there is nothing left to approve.
    if (current.kind !== 'intentional_change' || !current.acId) {
      return fail(400, 'This verdict is not an authorised change and cannot be ratified');
    }

    if (!current.proposedDiff) {
      return fail(400, 'This verdict is not actionable');
    }

    if (!findCriterion(current.acId)) {
      return fail(
        409,
        `Acceptance criterion ${current.acId} no longer exists in the specification`,
      );
    }

    if (current.humanDecision === 'awaiting_second_approval') {
      if (sameReviewer(current.decidedBy ?? '', reviewerName)) {
        return fail(
          409,
          `${current.decidedBy} already provided the first approval — a second, different ` +
            'person is required.',
        );
      }
      appendDecision(current, 'approved', reviewerName);
      return NextResponse.json({ ok: true, status: 'approved' });
    }

    // current.humanDecision === 'pending' — this is the first approval.
    appendDecision(current, 'awaiting_second_approval', reviewerName);
    return NextResponse.json({ ok: true, status: 'awaiting_second_approval' });
  });
}
