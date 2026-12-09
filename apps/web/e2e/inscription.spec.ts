import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

/**
 * Parcours WEB-01 / WEB-MDP-02 contre le build « mock » (npm run build:mock puis npm run preview:mock, BASE_URL=http://localhost:4173) :
 * du CTA de la page publique au lien de confirmation, puis a la connexion. Controles : contraste AA reel (axe, color-contrast),
 * jetons jamais dans un stockage du navigateur, aucun en-tete X-RF-Replay, aucune session apres la confirmation.
 * Captures dans e2e-captures/ (non versionne). Sur la pile reelle, remplacer le lien de developpement par le simulateur e-mail (QA-02).
 */
const axeSrc = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const SHOTS = 'e2e-captures';

async function axeScan(page: Page, label: string, scope?: string) {
  await page.addScriptTag({ content: axeSrc });
  const bad = await page.evaluate(async (sel) => {
    const axe = (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { impact: string; nodes: { target: string[]; any: { message: string }[] }[] }[] }> } }).axe;
    const ctx = sel ? (document.querySelector(sel) as unknown as Document) : document;
    const r = await axe.run(ctx, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} : ${n.any[0]?.message ?? ''}`));
  }, scope);
  expect(bad, label).toEqual([]);
}

for (const [name, width] of [['bureau', 1280], ['mobile', 390]] as const) {
  test(`du CTA a la connexion : formulaire, e-mail, confirmation, connexion (${name})`, async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true });
    const headers: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/v1/')) headers.push(...Object.keys(r.headers()).map((h) => h.toLowerCase()));
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');

    // WEB-01 : carte d'essai lue de GET /plans, CTA vers /inscription
    const card = page.getByRole('heading', { name: /^Essai gratuit \d+ jours$/ });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();
    await page.locator('#tarifs').screenshot({ path: `${SHOTS}/${name}-1-tarifs.png` });
    await axeScan(page, 'carte essai', '.plan-trial');
    await expect(page.getByRole('link', { name: 'Commencer gratuitement' })).toHaveAttribute('href', '/inscription');
    await page.getByRole('link', { name: 'Créer mon compte' }).click();
    await expect(page).toHaveURL(/\/inscription$/);

    // WEB-MDP-02 : un formulaire
    await expect(page.getByRole('heading', { level: 1, name: 'Créez votre compte' })).toBeVisible();
    await page.getByLabel('Pays').selectOption({ label: 'Cameroun (+237)' });
    await axeScan(page, 'formulaire');
    await page.screenshot({ path: `${SHOTS}/${name}-2-formulaire.png`, fullPage: true });

    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await expect(page.getByText('Pour créer un compte, acceptez les conditions d’utilisation.')).toBeVisible();
    await axeScan(page, 'formulaire avec erreurs');
    await page.screenshot({ path: `${SHOTS}/${name}-2b-erreurs.png`, fullPage: true });

    await page.getByLabel('Numéro de téléphone').fill('6 99 12 34 56');
    await page.getByLabel('Adresse e-mail').fill('awa@exemple.cm');
    await page.getByLabel('Mot de passe').fill('une phrase facile');
    await page.getByLabel(/J’accepte les conditions d’utilisation/).check();
    await page.getByRole('button', { name: 'Créer mon compte' }).click();

    // « Verifiez votre boite mail »
    const mail = page.getByRole('heading', { level: 1, name: 'Vérifiez votre boîte mail' });
    await expect(mail).toBeFocused();
    await expect(page.getByText(/Nous avons écrit à awa@exemple\.cm/)).toBeVisible();
    await axeScan(page, 'boite mail');
    await page.screenshot({ path: `${SHOTS}/${name}-3-boite-mail.png`, fullPage: true });

    // le lien du message (en mock : lien de developpement) ; le jeton quitte la barre d'adresse
    await page.getByRole('link', { name: '/compte/confirmer' }).click();
    await expect(page).toHaveURL(/\/compte\/confirmer$/);
    // aperçu : jamais de confirmation sans clic ni sans le mot de passe choisi
    await expect(page.getByText(/Créer le compte du numéro \+237 .+ \(demande du .+\) \?/)).toBeVisible();
    await axeScan(page, 'apercu');
    await page.screenshot({ path: `${SHOTS}/${name}-4a-apercu.png`, fullPage: true });
    await page.getByLabel('Mot de passe choisi à l’inscription').fill('mauvais mot de passe');
    await page.getByRole('button', { name: 'Oui, créer mon compte' }).click();
    await expect(page.getByText(/Ce n’est pas le mot de passe choisi à l’inscription/)).toBeVisible();
    await page.getByLabel('Mot de passe choisi à l’inscription').fill('une phrase facile');
    await page.getByRole('button', { name: 'Oui, créer mon compte' }).click();
    await expect(page.getByText(/Votre essai gratuit est valable jusqu’au .+ inclus\./)).toBeVisible();
    expect(await page.evaluate(() => window.location.hash)).toBe('');
    await axeScan(page, 'confirmation');
    await page.screenshot({ path: `${SHOTS}/${name}-4-confirmation.png`, fullPage: true });

    // aucune session ouverte par la confirmation
    const stored = await page.evaluate(() => Object.keys(localStorage));
    expect(stored).toEqual([]);

    // connexion par mot de passe
    await page.getByRole('link', { name: 'Me connecter' }).click();
    await expect(page).toHaveURL(/\/connexion$/);
    await expect(page.getByRole('link', { name: 'Créer un compte' })).toHaveAttribute('href', '/inscription');
    await axeScan(page, 'connexion');
    await page.screenshot({ path: `${SHOTS}/${name}-5-connexion.png`, fullPage: true });
    await page.getByLabel('Téléphone ou e-mail').fill('awa@exemple.cm');
    await page.getByLabel('Mot de passe').fill('une phrase facile');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByRole('heading', { name: 'Vous êtes connecté' })).toBeVisible();
    await axeScan(page, 'connecte');

    // jetons en memoire seulement ; jamais X-RF-Replay
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
    expect(headers).not.toContain('x-rf-replay');
  });
}

test('lien déjà utilisé : message du contrat, connexion proposée', async ({ page }) => {
  await page.goto('/inscription');
  await page.getByLabel('Pays').selectOption({ label: 'Cameroun (+237)' });
  await page.getByLabel('Numéro de téléphone').fill('6 99 12 34 56');
  await page.getByLabel('Adresse e-mail').fill('awa@exemple.cm');
  await page.getByLabel('Mot de passe').fill('une phrase facile');
  await page.getByLabel(/J’accepte les conditions d’utilisation/).check();
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  const href = await page.getByRole('link', { name: '/compte/confirmer' }).getAttribute('href');
  await page.goto(href!);
  await page.getByLabel('Mot de passe choisi à l’inscription').fill('une phrase facile');
  await page.getByRole('button', { name: 'Oui, créer mon compte' }).click();
  await expect(page.getByText(/valable jusqu’au/)).toBeVisible();
  await page.goto('/');
  await page.goto(href!);
  await expect(page.getByText('Ce lien n’est plus valable. Si vous avez déjà confirmé, connectez-vous. Sinon, demandez-en un nouveau.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Me connecter' })).toBeVisible();
});

test('« Ce n’est pas moi » : rien n’est créé', async ({ page }) => {
  await page.goto('/inscription');
  await page.getByLabel('Pays').selectOption({ label: 'Cameroun (+237)' });
  await page.getByLabel('Numéro de téléphone').fill('6 99 12 34 56');
  await page.getByLabel('Adresse e-mail').fill('awa@exemple.cm');
  await page.getByLabel('Mot de passe').fill('une phrase facile');
  await page.getByLabel(/J’accepte les conditions d’utilisation/).check();
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await page.getByRole('link', { name: '/compte/confirmer' }).click();
  await page.getByRole('button', { name: 'Ce n’est pas moi' }).click();
  await expect(page.getByText('C’est noté, rien n’a été créé.')).toBeVisible();
});

test('« Choisir Pro » mène à /inscription?formule=pro ; Structure garde « Être rappelé »', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Être rappelé' })).toHaveAttribute('href', '#demarrer');
  await page.getByRole('link', { name: 'Choisir Pro' }).click();
  await expect(page).toHaveURL(/\/inscription\?formule=pro$/);
});

test('parcours au clavier : tabulation dans l’ordre, soumission par Entrée', async ({ page }) => {
  await page.goto('/inscription');
  await page.getByLabel('Pays').selectOption({ label: 'Cameroun (+237)' });
  await page.getByLabel('Numéro de téléphone').focus();
  await page.keyboard.type('699123456');
  await page.keyboard.press('Tab'); // nom
  await page.keyboard.press('Tab'); // e-mail
  await page.keyboard.type('awa@exemple.cm');
  await page.keyboard.press('Tab');
  await page.keyboard.type('une phrase facile');
  await page.keyboard.press('Tab'); // afficher le mot de passe
  await page.keyboard.press('Tab'); // CGU
  await page.keyboard.press('Space');
  await expect(page.getByLabel(/J’accepte les conditions d’utilisation/)).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Vérifiez votre boîte mail' })).toBeVisible();
});
