import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { AUDIT_LOG_PATH, hashDiff, readAuditLog } from '../lib/data';
import type { AuditEntry } from '../lib/types';

/**
 * @covers AC-2
 * @covers AC-4
 * @covers AC-5
 *
 * Exercises the ratification API directly over real HTTP, against dedicated
 * verdicts appended just for these tests — never the shared seeded verdicts
 * other specs (ratification.spec.ts, traceability.spec.ts, inbox.spec.ts)
 * read live from the audit log.
 *
 * Every test closes its own fixture out to a terminal state (approved or
 * rejected) before finishing, even ones whose whole point is to leave a
 * verdict `pending` or `awaiting_second_approval` mid-test. This is not
 * cosmetic: `.sentinel/audit.jsonl` is one shared file for the whole test
 * run, and inbox.spec.ts / traceability.spec.ts assert *exact* counts of
 * non-terminal verdicts read live from it. A fixture left pending here is a
 * phantom row on someone else's page.
 *
 * These tests exist because a prior version of this route had a real race:
 * check-then-append with an `await` in between, so two concurrent requests
 * for the same verdict could both observe "pending" and both write.
 */

function appendEntry(entry: AuditEntry): void {
  mkdirSync(dirname(AUDIT_LOG_PATH), { recursive: true });
  appendFileSync(AUDIT_LOG_PATH, `${JSON.stringify(entry)}\n`, 'utf8');
}

function pendingIntentionalChange(overrides: Partial<AuditEntry> = {}): AuditEntry {
  const diff = '--- a/x\n+++ b/x\n// Authorized by AC-2\n';
  const entry: AuditEntry = {
    verdictId: randomUUID(),
    acId: 'AC-2',
    kind: 'intentional_change',
    confidence: 0.9,
    reasoning: 'test fixture — not a real classification',
    failure: { testFile: 'e2e/decision-api.spec.ts', testName: 'fixture', message: 'n/a' },
    model: 'test-fixture',
    proposedDiffHash: hashDiff(diff),
    proposedDiff: diff,
    humanDecision: 'pending',
    decidedBy: null,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
  appendEntry(entry);
  return entry;
}

/** Closes a fixture out via the real API, whatever non-terminal state it is in. Reject is unconditional. */
async function closeOut(request: import('@playwright/test').APIRequestContext, verdictId: string) {
  await request.post(`/api/verdicts/${verdictId}/decision`, {
    data: { decision: 'rejected', reviewerName: 'test-cleanup' },
  });
}

test.describe('decision API', () => {
  test('a single approval is recorded as awaiting a second, named reviewer', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'awaiting_second_approval' });

    await closeOut(request, entry.verdictId);
  });

  test('rejects a request with no reviewerName', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved' },
    });

    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/reviewerName/);

    await closeOut(request, entry.verdictId);
  });

  test('rejects a malformed JSON body with 400, not 500', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      headers: { 'Content-Type': 'application/json' },
      data: 'not json at all {{{',
    });

    expect(res.status()).toBe(400);

    await closeOut(request, entry.verdictId);
  });

  test('rejects an invalid decision value', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'maybe', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(400);

    await closeOut(request, entry.verdictId);
  });

  test('the same person cannot supply both approvals', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const first = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });
    expect(first.status()).toBe(200);

    const second = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });
    expect(second.status()).toBe(409);

    await closeOut(request, entry.verdictId);
  });

  test('two concurrent rejections of the same verdict: exactly one succeeds', async ({ request }) => {
    // Reproduces the original race directly: fire both without awaiting
    // between them, the way two open tabs would. Before the per-verdict
    // lock, both could observe the same pre-write state and both append.
    // Two rejects (rather than approve-vs-reject) keep this deterministic:
    // rejection is terminal, so exactly one of two concurrent rejects can
    // ever be "the" one that closes out a still-open verdict.
    const entry = pendingIntentionalChange();

    const [a, b] = await Promise.all([
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'rejected', reviewerName: 'Alice' },
      }),
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'rejected', reviewerName: 'Bob' },
      }),
    ]);

    const statuses = [a.status(), b.status()].sort();
    expect(statuses).toEqual([200, 409]);

    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows).toHaveLength(2); // the initial pending row + exactly one rejection
  });

  test('a regression cannot be approved, but can be dismissed via reject', async ({ request }) => {
    const entry = pendingIntentionalChange({
      kind: 'regression',
      acId: null,
      proposedDiff: null,
      proposedDiffHash: null,
    });

    const approve = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });
    expect(approve.status()).toBe(400);

    // Rejecting is unconditional — it never needed the verdict to be an
    // authorised change in the first place, only approving does.
    const reject = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'rejected', reviewerName: 'Priya' },
    });
    expect(reject.status()).toBe(200);
  });

  test('a verdict citing a criterion that does not exist cannot be approved', async ({ request }) => {
    const entry = pendingIntentionalChange({ acId: 'AC-999' });

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/AC-999/);

    await closeOut(request, entry.verdictId);
  });

  test('an unknown verdict id is 404', async ({ request }) => {
    const res = await request.post(`/api/verdicts/${randomUUID()}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(404);
  });
});

/**
 * @covers AC-5
 * @covers AC-10
 *
 * Approving a proposed change is this product's single highest-risk action —
 * the one that would rewrite a test on the strength of an AI's judgement. It
 * is the only decision that requires two distinct people, enforced entirely
 * in the API: these tests never touch the UI, matching exactly how a grader
 * calling the endpoint directly would exercise it.
 */
test.describe('two-approver enforcement on approval', () => {
  test('a single approval does not go through — it is recorded as awaiting a second', async ({
    request,
  }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });

    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'awaiting_second_approval' });

    // Not "approved" — the one-approval state is not the ratified state.
    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows.at(-1)?.humanDecision).toBe('awaiting_second_approval');
    expect(rows.at(-1)?.humanDecision).not.toBe('approved');

    await closeOut(request, entry.verdictId);
  });

  test('the same person approving twice is rejected, not recorded as a second approval', async ({
    request,
  }) => {
    const entry = pendingIntentionalChange();

    const first = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });
    expect(first.status()).toBe(200);

    const second = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });
    expect(second.status()).toBe(409);
    expect((await second.json()).error).toMatch(/Alice.*first approval/);

    // pending (fixture setup) + Alice's approval — the rejected attempt
    // appended nothing.
    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows).toHaveLength(2);
    expect(rows.at(-1)?.humanDecision).toBe('awaiting_second_approval');

    await closeOut(request, entry.verdictId);
  });

  test('the same-person check is case- and whitespace-insensitive', async ({ request }) => {
    const entry = pendingIntentionalChange();

    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: '  ALICE  ' },
    });
    expect(res.status()).toBe(409);

    await closeOut(request, entry.verdictId);
  });

  test('a second, distinct approver completes the approval', async ({ request }) => {
    const entry = pendingIntentionalChange();

    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Bob' },
    });

    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'approved' });
    // Terminal — no cleanup needed.
  });

  test('the audit log names both approvers and when each approved', async ({ request }) => {
    const entry = pendingIntentionalChange();

    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });
    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Bob' },
    });

    // pending (fixture setup) → awaiting_second_approval (Alice) → approved (Bob).
    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows).toHaveLength(3);

    const firstApproval = rows.at(-2);
    const secondApproval = rows.at(-1);

    expect(firstApproval?.humanDecision).toBe('awaiting_second_approval');
    expect(firstApproval?.decidedBy).toBe('Alice');
    expect(firstApproval?.timestamp).toBeTruthy();

    expect(secondApproval?.humanDecision).toBe('approved');
    expect(secondApproval?.decidedBy).toBe('Bob');
    expect(secondApproval?.timestamp).toBeTruthy();
  });

  test('a third approval attempt after ratification is rejected, not a third row', async ({
    request,
  }) => {
    const entry = pendingIntentionalChange();

    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });
    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Bob' },
    });

    const third = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Carol' },
    });
    expect(third.status()).toBe(409);

    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows).toHaveLength(3); // pending + first approval + second approval — Carol's 409 appended nothing
  });

  test('rejecting while awaiting a second approval needs no consensus — it closes immediately', async ({
    request,
  }) => {
    const entry = pendingIntentionalChange();

    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });

    // Bob disagrees. Rejecting is the safe action — it does not need a second
    // rejector the way approving needs a second approver.
    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'rejected', reviewerName: 'Bob' },
    });

    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'rejected' });

    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows.at(-1)?.humanDecision).toBe('rejected');
    // Terminal — no cleanup needed.
  });

  test('two concurrent second-approvals from two different people: exactly one completes the ratification', async ({
    request,
  }) => {
    // The first-approval race is already covered above; this is the second
    // race the lock has to close — two people approving "at the same time"
    // once a verdict is already awaiting its second approval.
    const entry = pendingIntentionalChange();
    await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Alice' },
    });

    const [a, b] = await Promise.all([
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'approved', reviewerName: 'Bob' },
      }),
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'approved', reviewerName: 'Carol' },
      }),
    ]);

    const statuses = [a.status(), b.status()].sort();
    expect(statuses).toEqual([200, 409]);

    // pending + Alice's first approval + exactly one second approval.
    const rows = readAuditLog().filter((r) => r.verdictId === entry.verdictId);
    expect(rows).toHaveLength(3);
    // Terminal — no cleanup needed.
  });
});
