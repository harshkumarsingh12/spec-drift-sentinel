import { test, expect } from '@playwright/test';
import { getActionableVerdicts, getPendingVerdicts } from '../lib/data';

/**
 * @covers AC-1
 *
 * The inbox has to keep regressions and authorised changes visibly distinct.
 * A regression is NOT actionable: there is nothing to approve, because the fix
 * belongs in the code. If the UI ever offers a way to "resolve" one, the product
 * has quietly become the thing it exists to prevent.
 *
 * Expectations are read from `.sentinel/audit.jsonl` via lib/data.ts — the same
 * file and the same functions the dashboard itself uses — rather than hardcoded,
 * so these tests assert that the UI faithfully renders real backend state, not
 * that it matches a number typed into a spec file.
 */

test.describe('drift inbox', () => {
  test('lists every actionable verdict, including ones awaiting a second approval', async ({
    page,
  }) => {
    // The inbox renders getActionableVerdicts() (pending + awaiting_second_approval),
    // a superset of getPendingVerdicts() — a verdict one approval away from
    // ratified is still something a reviewer must act on.
    const actionable = getActionableVerdicts();
    await page.goto('/inbox');
    await expect(page.getByRole('heading', { name: 'Drift inbox' })).toBeVisible();
    await expect(page.getByTestId('verdict-row')).toHaveCount(actionable.length);
  });

  test('distinguishes regressions from authorised changes', async ({ page }) => {
    await page.goto('/inbox');
    const kinds = await page.getByTestId('verdict-kind').allTextContents();
    expect(kinds).toContain('regression');
    expect(kinds).toContain('intentional change');
  });

  test('every regression offers no route to approving anything', async ({ page }) => {
    await page.goto('/inbox');

    const regression = page
      .getByTestId('verdict-row')
      .filter({ has: page.getByTestId('verdict-kind').filter({ hasText: 'regression' }) });

    // Real seed data may contain more than one regression — check all of
    // them, not just the first, so a second regression rendered as
    // actionable would not slip past this test.
    const count = await regression.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await expect(regression.nth(i)).toContainText('Not actionable');
      // Wrapping it in a link would imply there is something to ratify.
      await expect(regression.nth(i).locator('xpath=ancestor::a')).toHaveCount(0);
    }
  });

  test('an authorised change links through to its proposal', async ({ page }) => {
    await page.goto('/inbox');

    const actionable = page
      .locator('a')
      .filter({ has: page.getByTestId('verdict-kind').filter({ hasText: 'intentional change' }) });

    await expect(actionable.first()).toBeVisible();
    await actionable.first().click();
    // Real verdict ids are UUIDs, not a fixed prefix — any non-empty id is fine.
    await expect(page).toHaveURL(/\/inbox\/[\w-]+$/);
  });

  test('surfaces low confidence rather than burying it', async ({ page }) => {
    const lowConfidence = getPendingVerdicts().find((v) => v.confidence < 0.6);
    if (!lowConfidence) throw new Error('seed data must include a low-confidence verdict — see scripts/seed-audit-log.mjs');
    const pct = `${Math.round(lowConfidence.confidence * 100)}%`;

    await page.goto('/inbox');
    await expect(page.getByTestId('low-confidence')).toBeVisible();
    await expect(page.getByTestId('low-confidence')).toContainText(pct);
  });
});
