import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Connexion par mot de passe (D-13) contre le build "mock" : connexion, oubli, page du lien (jeton dans le fragment, efface de
 * l'adresse), accessibilite (axe-core : aucune violation serieuse ou critique). SHOT_DIR : captures pour la revue de fidelite.
 */
const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');

async function serious(page: import('@playwright/test').Page) {
  await page.mouse.move(0, 0); // pas d'etat survol
  await page.waitForTimeout(500); // fin de la transition de couleur du bouton (axe lirait une couleur intermediaire)
  await page.addScriptTag({ content: axeSrc });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: { id: string; impact: string | null }[] }> } }).axe;
    return (await axe.run(document)).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
  });
}
const shot = async (page: import('@playwright/test').Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
};

for (const width of [1280, 390]) {
  test(`parcours mot de passe a ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/admin/login');
    await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await shot(page, `login-${width}`);

    await page.getByLabel('Téléphone ou e-mail').fill('+237690000002');
    await page.getByLabel('Mot de passe').fill('faux-mot-de-passe');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByRole('alert')).toContainText('Identifiant ou mot de passe incorrect');
    expect(await serious(page)).toEqual([]);
    await shot(page, `login-erreur-${width}`);

    await page.getByRole('link', { name: 'Mot de passe oublié ?' }).click();
    await page.getByLabel('Téléphone ou e-mail').fill('aicha@exemple.org');
    await page.getByRole('button', { name: 'Envoyer le lien' }).click();
    await expect(page.getByText(/Si un compte correspond/)).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await shot(page, `oubli-${width}`);

    // Lien du mode demonstration : la page lit le fragment puis l'efface de la barre d'adresse.
    const link = await page.getByRole('link', { name: /#t=/ }).getAttribute('href');
    await page.goto(link as string);
    await expect(page.getByRole('heading', { name: 'Choisir un mot de passe' })).toBeVisible();
    expect(page.url()).not.toContain('#t=');
    expect(await serious(page)).toEqual([]);
    await shot(page, `nouveau-${width}`);
    await page.getByLabel('Nouveau mot de passe').fill('une phrase facile');
    await page.getByLabel('Confirmer le mot de passe').fill('une phrase facile');
    await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
    await expect(page.getByText('Votre mot de passe est enregistré. Connectez-vous avec.')).toBeVisible();
    await shot(page, `connexion-apres-${width}`);

    await page.getByLabel('Téléphone ou e-mail').fill('+237690000002');
    await page.getByLabel('Mot de passe').fill('demo-motdepasse');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL(/\/admin(?!\/login)/);
  });
}

test('lien inconnu, expire ou deja utilise : ecran « lien plus valable »', async ({ page }) => {
  await page.goto('/compte/nouveau-mot-de-passe#t=' + 'x'.repeat(43));
  await page.getByLabel('Nouveau mot de passe').fill('une phrase facile');
  await page.getByLabel('Confirmer le mot de passe').fill('une phrase facile');
  await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
  await expect(page.getByRole('heading', { name: 'Ce lien n’est plus valable' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Mot de passe oublié' })).toBeVisible();
});
