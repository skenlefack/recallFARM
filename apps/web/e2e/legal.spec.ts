import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

/** Pages /conditions, /confidentialite, /partenaires (WEB-LEGAL-01, WEB-PART-01) : liens du pied de page, axe, captures (e2e-captures, non versionne). */
const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const SHOTS = 'e2e-captures';

async function axeScan(page: Page, label: string) {
  await page.addScriptTag({ content: axeSrc });
  const bad = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { impact: string; id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(',')}`);
  });
  expect(bad, label).toEqual([]);
}

for (const [name, width] of [['1280', 1280], ['390', 390]] as const) {
  test(`pied de page, conditions, confidentialite, partenaires (${name})`, async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const footer = page.getByRole('contentinfo');
    await expect(footer.getByText('Fiches et audios')).toHaveCount(0);
    await expect(footer.getByRole('link', { name: 'Charte des données' })).toHaveAttribute('href', '/confidentialite');
    await expect(footer.getByRole('link', { name: "Conditions d'utilisation" })).toHaveAttribute('href', '/conditions');
    await expect(footer.getByRole('link', { name: 'Devenir partenaire' })).toHaveAttribute('href', '/partenaires');

    await footer.getByRole('link', { name: "Conditions d'utilisation" }).click();
    await expect(page).toHaveURL(/\/conditions$/);
    await expect(page.getByRole('note')).toContainText('Version provisoire, en cours de relecture juridique');
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await axeScan(page, 'conditions');
    await page.screenshot({ path: `${SHOTS}/conditions-${name}.png`, fullPage: true });
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('note')).toContainText('Provisional version, under legal review');

    await page.goto('/');
    await page.getByRole('contentinfo').getByRole('link', { name: 'Charte des données' }).click();
    await expect(page).toHaveURL(/\/confidentialite$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Politique de confidentialité');
    await axeScan(page, 'confidentialite');
    await page.screenshot({ path: `${SHOTS}/confidentialite-${name}.png`, fullPage: true });
    // sommaire : un lien mene a sa section
    await page.getByRole('navigation', { name: 'Sommaire' }).getByRole('link').nth(3).click();
    expect(page.url()).toContain('#');

    await page.goto('/');
    await page.getByRole('contentinfo').getByRole('link', { name: 'Devenir partenaire' }).click();
    await expect(page).toHaveURL(/\/partenaires$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Devenir partenaire' })).toBeVisible();
    await expect(page.getByRole('form', { name: 'Être rappelé' })).toBeVisible();
    await axeScan(page, 'partenaires');
    await page.screenshot({ path: `${SHOTS}/partenaires-${name}.png`, fullPage: true });
  });
}
