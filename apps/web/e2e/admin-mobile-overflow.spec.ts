import { test, expect } from '@playwright/test';

/**
 * Administration des paiements a 390 px : aucune page ne defile horizontalement (revue UX B1).
 * Tourne contre le build "mock" (voir admin-paiement.spec.ts). Compte 690000009 = platform_admin.
 */
test.use({ viewport: { width: 390, height: 800 } });

const PAGES = [
  ['paiements', '/admin/paiements'],
  ['agregateurs', '/admin/agregateurs'],
  ['fiche agregateur', '/admin/agregateurs/nokash'],
  ['routage', '/admin/routage'],
  ['notifications', '/admin/notifications'],
] as const;

test('aucune page de l’administration des paiements ne depasse la largeur de l’ecran a 390 px', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByLabel('Numéro de téléphone').fill('690000009');
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await page.getByLabel('Code reçu par SMS').fill('123456');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL(/\/admin(?!\/login)/);
  for (const [name, path] of PAGES) {
    await page.goto(path);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForTimeout(800); // donnees du simule chargees
    const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(scroll, `${name} : scrollWidth ${scroll} > ${inner}`).toBeLessThanOrEqual(inner);
  }
});
