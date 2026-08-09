import { test, expect } from '@playwright/test';
import { getAuditLog, getTraceability } from '../lib/data';

/**
 * `filter({ hasText: 'AC-1' })` is a substring match — it also matches "AC-10",
 * which this suite did not have to worry about until AC-10 was added. Select
 * by the row's own `data-ac-id` attribute instead, which is an exact identity,
 * not a text search.
 */
function matrixRowFor(page: import('@playwright/test').Page, acId: string) {
  return page.locator(`[data-testid="matrix-row"][data-ac-id="${acId}"]`);
}

/**
 * @covers AC-4
 *
 * The matrix makes spec rot visible; the timeline is the audit trail a judge
 * scrolls to reconstruct who signed off on what. Both are read-only, so these
 * tests are about the information actually being present and distinguishable.
 *
 * Expectations come from lib/data.ts's real scan of spec/PRD.md and the repo
 * tree (matrix) and from `.sentinel/audit.jsonl` (timeline) — the same sources
 * the pages themselves read — so a passing test means the UI faithfully
 * reflects the real project, not a fixture standing in for it.
 */

test.describe('traceability matrix', () => {
  test('lists every criterion in the real spec', async ({ page }) => {
    const rows = getTraceability();
    await page.goto('/matrix');
    await expect(page.getByTestId('matrix-row')).toHaveCount(rows.length);

    // Independent of the exact count above: if the data layer regressed to
    // returning nothing at all (the failure mode a broken @covers scanner or
    // a broken spec parse produces), this floor still catches it even where
    // the count-equality check above would trivially agree with a wrong zero.
    expect(rows.length).toBeGreaterThanOrEqual(6);
  });

  test('shows the real coverage status for every criterion', async ({ page }) => {
    const rows = getTraceability();
    await page.goto('/matrix');

    for (const row of rows) {
      const matrixRow = matrixRowFor(page, row.acId);
      await expect(matrixRow).toContainText(row.status);
    }
  });

  test('the summary counts agree with the rows actually rendered', async ({ page }) => {
    // Both the summary pills and the per-row badges are computed from the
    // same `traceability` array in one render, but by separate code paths —
    // this catches the two disagreeing (an off-by-one in one filter, a badge
    // rendering the wrong status) independently of whether getTraceability()
    // itself is correct, which tests/traceability.test.ts already covers.
    await page.goto('/matrix');

    const summaryText = await page.locator('.matrix-summary').innerText();
    const [coveredCount, untestedCount, orphanedCount] =
      summaryText.match(/\d+/g)?.map(Number) ?? [];

    const rows = page.getByTestId('matrix-row');
    const total = await rows.count();
    let covered = 0;
    let untested = 0;
    let orphaned = 0;
    for (let i = 0; i < total; i++) {
      const text = await rows.nth(i).innerText();
      if (text.includes('orphaned')) orphaned++;
      else if (text.includes('untested')) untested++;
      else if (text.includes('covered')) covered++;
    }

    expect(coveredCount).toBe(covered);
    expect(untestedCount).toBe(untested);
    expect(orphanedCount).toBe(orphaned);
  });

  test('names the file claiming coverage, not just a checkmark', async ({ page }) => {
    const covered = getTraceability().find((r) => r.status === 'covered');
    if (!covered) throw new Error('expected at least one covered criterion in the real repo');
    const coveringFile = covered.testFiles[0] ?? covered.coveredBy[0];

    await page.goto('/matrix');
    const matrixRow = matrixRowFor(page, covered.acId);
    await expect(matrixRow).toContainText(coveringFile!);
  });

  // Each status word is asserted only when the real repo currently has at
  // least one criterion in that state — the repo's own coverage naturally
  // moves between all-covered and having gaps as the project is built out.
  // This is a live check against real state, not a fixture, so the
  // assertion is scoped to what can honestly be claimed right now.
  for (const status of ['covered', 'untested', 'orphaned'] as const) {
    test(`shows the ${status} status when a real criterion has it`, async ({ page }) => {
      const hasStatus = getTraceability().some((r) => r.status === status);
      test.skip(!hasStatus, `no ${status} criterion in the current spec right now`);

      await page.goto('/matrix');
      const all = (await page.getByTestId('matrix-row').allTextContents()).join(' ');
      expect(all).toContain(status);
    });
  }

  test('says plainly when nothing covers a criterion', async ({ page }) => {
    const orphaned = getTraceability().find((r) => r.status === 'orphaned');
    test.skip(!orphaned, 'no orphaned criterion in the current spec — nothing to assert yet');

    await page.goto('/matrix');
    await expect(page.getByText('nothing claims this criterion')).toBeVisible();
  });
});

test.describe('audit timeline', () => {
  test('lists every recorded decision', async ({ page }) => {
    const entries = getAuditLog();
    await page.goto('/timeline');
    await expect(page.getByTestId('timeline-entry')).toHaveCount(entries.length);
  });

  test('shows pending, approved and rejected decisions', async ({ page }) => {
    await page.goto('/timeline');
    const all = (await page.getByTestId('timeline-entry').allTextContents()).join(' ');

    expect(all).toContain('pending');
    expect(all).toContain('approved');
    expect(all).toContain('rejected');
  });

  test('records who decided each entry, worded for what that row represents', async ({ page }) => {
    // Approving is the one action requiring two distinct people, so the log
    // distinguishes the first approval from the second rather than using one
    // generic "ratified by" for both — this is the audit trail's answer to
    // "who approved and when, for both approvals."
    await page.goto('/timeline');
    const all = (await page.getByTestId('timeline-entry').allTextContents()).join(' ');
    expect(all).toMatch(/first approved by/);
    expect(all).toMatch(/second approved by/);
    expect(all).toMatch(/rejected by/);
  });

  test('orders newest first', async ({ page }) => {
    await page.goto('/timeline');
    const timestamps = await page.getByTestId('timeline-timestamp').allTextContents();

    const sorted = [...timestamps].sort().reverse();
    expect(timestamps).toEqual(sorted);
  });
});
