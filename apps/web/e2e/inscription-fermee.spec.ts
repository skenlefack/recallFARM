import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

/** Etat « inscription fermee » (Q-WEB-MDP-12) sur le build mock : GET /countries rend signup_open = false (sessionStorage `mock-signup-closed`). */
const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const SHOTS = 'e2e-captures';

async function axeScan(page: Page, label: string) {
  await page.addScriptTag({ content: axeSrc });
  const bad = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { impact: string; id: string }[] }> } }).axe;
    const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
  });
  expect(bad, label).toEqual([]);
}

for (const [name, width] of [['1280', 1280], ['390', 390]] as const) {
  test(`inscription fermee : message et formulaire de rappel (${name})`, async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => sessionStorage.setItem('mock-signup-closed', '1'));
    await page.goto('/');
    // le CTA mene toujours a /inscription
    await page.getByRole('link', { name: 'Commencer gratuitement' }).click();
    await expect(page).toHaveURL(/\/inscription$/);
    await expect(page.getByText('L’inscription ouvre bientôt. Laissez vos coordonnées : nous vous préviendrons.')).toBeVisible();
    await expect(page.getByLabel('Mot de passe')).toHaveCount(0);
    await axeScan(page, 'inscription fermee');
    await page.screenshot({ path: `${SHOTS}/inscription-fermee-${name}.png`, fullPage: true });
    await page.getByLabel('Numéro de téléphone').fill('+237 6 99 12 34 56');
    await page.getByRole('button', { name: 'Être rappelé' }).click();
    await expect(page.getByText(/dans les meilleurs délais/)).toBeVisible();
  });
}
