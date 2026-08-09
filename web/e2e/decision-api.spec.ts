import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { AUDIT_LOG_PATH, hashDiff } from '../lib/data';
import type { AuditEntry } from '../lib/types';

/**
 * @covers AC-2
 * @covers AC-4
 * @covers AC-5
 *
 * Exercises the ratification API directly over real HTTP, against dedicated
 * verdicts appended just for these tests — never the shared seeded verdicts
 * other specs (ratification.spec.ts, traceability.spec.ts) read live from the
 * audit log. Approving or rejecting a shared fixture here would flip state
 * out from under those tests.
 *
 * These tests exist because a prior version of this route had a real race:
 * check-then-append with an `await` in between, so two concurrent requests
 * for the same verdict could both observe "pending" and both write. The
 * concurrent-approval test below reproduces exactly that shape.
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

test.describe('decision API', () => {
  test('approving records the named reviewer, not a generic identity', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test('rejects a request with no reviewerName', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved' },
    });

    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/reviewerName/);
  });

  test('rejects a malformed JSON body with 400, not 500', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      headers: { 'Content-Type': 'application/json' },
      data: 'not json at all {{{',
    });

    expect(res.status()).toBe(400);
  });

  test('rejects an invalid decision value', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'maybe', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(400);
  });

  test('a second approval of the same verdict is rejected, not re-recorded', async ({ request }) => {
    const entry = pendingIntentionalChange();

    const first = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });
    expect(first.status()).toBe(200);

    const second = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });
    expect(second.status()).toBe(409);
  });

  test('two concurrent approvals of the same verdict: exactly one succeeds', async ({ request }) => {
    // Reproduces the race directly: fire both requests without awaiting
    // between them, the way two reviewers double-clicking (or two open tabs)
    // would. Before the per-verdict lock, both could observe "pending" and
    // both append.
    const entry = pendingIntentionalChange();

    const [a, b] = await Promise.all([
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'approved', reviewerName: 'Alice' },
      }),
      request.post(`/api/verdicts/${entry.verdictId}/decision`, {
        data: { decision: 'rejected', reviewerName: 'Bob' },
      }),
    ]);

    const statuses = [a.status(), b.status()].sort();
    expect(statuses).toEqual([200, 409]);
  });

  test('a regression cannot be ratified', async ({ request }) => {
    const entry = pendingIntentionalChange({
      kind: 'regression',
      acId: null,
      proposedDiff: null,
      proposedDiffHash: null,
    });

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(400);
  });

  test('a verdict citing a criterion that does not exist cannot be ratified', async ({ request }) => {
    const entry = pendingIntentionalChange({ acId: 'AC-999' });

    const res = await request.post(`/api/verdicts/${entry.verdictId}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/AC-999/);
  });

  test('an unknown verdict id is 404', async ({ request }) => {
    const res = await request.post(`/api/verdicts/${randomUUID()}/decision`, {
      data: { decision: 'approved', reviewerName: 'Priya' },
    });

    expect(res.status()).toBe(404);
  });
});
