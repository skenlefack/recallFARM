import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';

/** Captures de /admin/login et /connexion (1280 et 390) sur le build mock : controle du .link-btn partage (44 px). Dossier non versionne. */
const SHOTS = 'e2e-captures';
for (const [name, width] of [['1280', 1280], ['390', 390]] as const) {
  for (const [label, path] of [['admin-login', '/admin/login'], ['connexion', '/connexion']] as const) {
    test(`capture ${label} ${name}`, async ({ page }) => {
      mkdirSync(SHOTS, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const link = page.locator('.link-btn').first();
      await expect(link).toBeVisible();
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `${SHOTS}/${label}-${name}.png`, fullPage: true });
    });
  }
}
