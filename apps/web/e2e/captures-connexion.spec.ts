import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');

/** Captures de /admin/login et /connexion (1280 et 390) sur le build mock : controle du .link-btn partage (44 px). Dossier non versionne. */
const SHOTS = 'e2e-captures';
for (const [name, width] of [['1280', 1280], ['390', 390]] as const) {
  for (const [label, path] of [['admin-login', '/admin/login'], ['connexion', '/connexion'], ['mot-de-passe-oublie', '/mot-de-passe-oublie'], ['nouveau-mot-de-passe', `/compte/nouveau-mot-de-passe#t=${'A'.repeat(43)}`]] as const) {
    test(`capture ${label} ${name}`, async ({ page }) => {
      mkdirSync(SHOTS, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const link = page.locator('.link-btn').first();
      await expect(link).toBeVisible();
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.addScriptTag({ content: axeSrc });
      const bad = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { impact: string; id: string }[] }> } }).axe;
        const r = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
        return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
      });
      expect(bad, label).toEqual([]);
      await page.screenshot({ path: `${SHOTS}/${label}-${name}.png`, fullPage: true });
    });
  }
}
