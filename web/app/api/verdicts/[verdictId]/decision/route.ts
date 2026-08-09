import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { NextResponse } from 'next/server';

import { AUDIT_LOG_PATH, findCriterion, findLatestEntry, hashDiff } from '@/lib/data';
import type { AuditEntry, HumanDecision } from '@/lib/types';

/**
 * Records a human ratification — approve or reject.
 *
 * Appends to the same `.sentinel/audit.jsonl` the CLI writes to (AC-4: one
 * append-only log, one vocabulary).
 *
 * Every check that matters happens inside `runExclusive`, atomically with the
 * write. Checking first and appending after — with an `await` in between —
 * is a race: two concurrent requests for the same verdict can both observe
 * "pending" before either has written, and both append, leaving the
 * append-only log holding an approval and a rejection for the same verdict.
 * The lock below serialises everything after the read, so the check and the
 * write happen as one unit.
 */

/**
 * A named identity, not authentication. Production would put a real
 * logged-in user here; what this route actually enforces is that a decision
 * always names *someone*, rather than the server process's own OS account —
 * which is a fixed value shared by every visitor to a public deployment and
 * answers "who approved this?" with the same wrong name every time.
 */
function readReviewerName(body: unknown): string | null {
  const name = (body as { reviewerName?: unknown } | null)?.reviewerName;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 80) : null;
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

    if (current.humanDecision !== 'pending') {
      return fail(409, `This verdict was already ${current.humanDecision}`);
    }

    // Re-validate at the moment of ratification, not just at classification
    // time. The spec can change between when a verdict was proposed and when
    // a human acts on it — if the cited criterion no longer exists, or the
    // verdict was never an authorised change in the first place, there is
    // nothing left to ratify.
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
      humanDecision: decision,
      decidedBy: reviewerName,
      timestamp: new Date().toISOString(),
    };

    mkdirSync(dirname(AUDIT_LOG_PATH), { recursive: true });
    appendFileSync(AUDIT_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf8');

    return NextResponse.json({ ok: true });
  });
}
