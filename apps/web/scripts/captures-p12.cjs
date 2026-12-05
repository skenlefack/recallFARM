// Captures des ecrans P1.2 (routage, arret global, creation depuis un modele, remboursement manuel, .btn-danger)
// sur le build mock servi par `vite preview` (http://localhost:4173).
// usage : node scripts/captures-p12.cjs <dossier de sortie>
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://localhost:4173';
const out = process.argv[2] || path.join(__dirname, '../captures-p12');
fs.mkdirSync(out, { recursive: true });

async function login(page, phone) {
  await page.goto(`${BASE}/admin/login`);
  await page.getByLabel('Numéro de téléphone').fill(phone);
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await page.getByLabel('Code reçu par SMS').fill('123456');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL(/\/admin(?!\/login)/);
}

const dangerStyle = (page, locator) =>
  locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, color: s.color, cursor: s.cursor, opacity: s.opacity, boxShadow: s.boxShadow, disabled: el.disabled, ariaDisabled: el.getAttribute('aria-disabled') };
  });

(async () => {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const shot = async (name, opts = {}) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, `${name}.png`), ...opts });
    console.log('capture', name);
  };
  const styles = {};

  await login(page, '690000009'); // platform_admin

  // routage
  await page.goto(`${BASE}/admin/routage`);
  await page.getByRole('table', { name: /Routes de paiement/ }).waitFor();
  await shot('routage', { fullPage: true });

  // un moyen qui ne serait plus couvert, puis le dialogue
  await page.getByRole('button', { name: 'Retirer la route 1' }).click();
  await page.getByRole('button', { name: 'Enregistrer le routage' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByLabel('Motif').fill('Retrait volontaire');
  await shot('routage-couverture-dialogue');
  await page.keyboard.press('Escape');

  // arret global
  await page.reload();
  await page.getByRole('button', { name: 'Arrêt global' }).click();
  await page.getByRole('dialog').waitFor();
  styles.arretGlobalConfirm = await dangerStyle(page, page.getByRole('button', { name: 'Arrêter tous les paiements' }));
  await page.getByLabel('Motif').fill('Incident chez l’agrégateur');
  await shot('arret-global-dialogue');
  await page.getByRole('button', { name: 'Arrêter tous les paiements' }).click();
  await page.getByText('Paiements arrêtés.').first().waitFor();
  await shot('arret-global-actif', { fullPage: true });
  await page.getByRole('button', { name: 'Reprendre les paiements' }).click();
  await page.getByLabel('Motif').fill('Retour à la normale');
  await page.getByRole('button', { name: 'Reprendre', exact: true }).click();
  await page.getByText('Paiements repris.').first().waitFor();

  // creation depuis un modele
  await page.goto(`${BASE}/admin/agregateurs`);
  await page.getByRole('table').waitFor();
  await shot('agregateurs-liste', { fullPage: true });
  await page.getByRole('button', { name: 'Nouvel agrégateur' }).click();
  await page.getByLabel('Modèle').selectOption('nokash');
  await page.getByRole('button', { name: 'Créer le brouillon' }).click();
  await shot('agregateur-creation-modele');
  await page.keyboard.press('Escape');

  // arret d'urgence d'un agregateur (ReasonDialog + btn-danger de la liste)
  styles.listeArretUrgence = await dangerStyle(page, page.getByRole('button', { name: /Arrêt d’urgence : NOKASH/ }));
  await page.getByRole('button', { name: /Arrêt d’urgence : NOKASH/ }).click();
  await page.getByRole('dialog').waitFor();
  styles.reasonDialogConfirm = await dangerStyle(page, page.getByRole('button', { name: 'Arrêter les paiements' }));
  await shot('danger-arret-urgence-dialogue');
  await page.keyboard.press('Escape');

  // fiche : test payant bloque (btn-danger desactive) et arret d'urgence
  await page.goto(`${BASE}/admin/agregateurs/nokash`);
  await page.getByRole('heading', { name: /secrets/i }).waitFor();
  const paid = page.getByRole('button', { name: 'Test payant' });
  await paid.scrollIntoViewIfNeeded();
  styles.testPayantBloque = await dangerStyle(page, paid);
  await shot('danger-test-payant-bloque');

  // paiements : remboursement manuel et remboursement existant
  await page.goto(`${BASE}/admin/paiements`);
  await page.getByLabel('Statut').selectOption('confirme');
  await page.getByRole('button', { name: /Détails du paiement/ }).first().click();
  await page.getByRole('dialog').waitFor();
  styles.remboursement = await dangerStyle(page, page.getByRole('button', { name: 'Rembourser' }));
  await shot('paiement-fiche');
  await page.getByRole('button', { name: 'Rembourser' }).click();
  await page.getByRole('dialog').waitFor();
  styles.remboursementConfirm = await dangerStyle(page, page.getByRole('button', { name: 'Confirmer le remboursement' }));
  await shot('danger-remboursement-dialogue');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Remboursement manuel' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Enregistrer le remboursement' }).click();
  await shot('paiement-remboursement-manuel');

  console.log(JSON.stringify(styles, null, 2));
  fs.writeFileSync(path.join(out, 'btn-danger-styles.json'), JSON.stringify(styles, null, 2));
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
