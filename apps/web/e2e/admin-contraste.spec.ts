import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Contraste AA (axe-core, regle color-contrast) des pages de l'administration des paiements a 1280 et 390 px.
 * jsdom ne calcule pas les couleurs rendues : cette verification se fait dans un vrai navigateur, contre le build "mock".
 */
const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const PAGES = ['/admin', '/admin/paiements', '/admin/agregateurs', '/admin/agregateurs/nokash', '/admin/routage', '/admin/notifications'];

for (const width of [1280, 390]) {
  test(`contraste AA a ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/admin/login');
    await page.getByLabel('Numéro de téléphone').fill('690000009');
    await page.getByRole('button', { name: 'Recevoir le code' }).click();
    await page.getByLabel('Code reçu par SMS').fill('123456');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL(/\/admin(?!\/login)/);
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForTimeout(1200);
      await page.addScriptTag({ content: axeSrc });
      const bad = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { nodes: { target: string[]; any: { message: string }[] }[] }[] }> } }).axe;
        return (await axe.run(document, { runOnly: ['color-contrast'] })).violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} : ${n.any[0]?.message ?? ''}`));
      });
      expect(bad, path).toEqual([]);
    }
  });
}
