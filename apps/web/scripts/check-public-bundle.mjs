// Controle du JavaScript public apres `vite build` : aucun texte interne (en-tete « PROJET » / « DRAFT — to be reviewed »,
// balises [A VALIDER] et leurs notes, references SEC-0x / Q-SEC / Q-RET) ne doit sortir dans dist/.
// Lance par `npm run build` (donc par la CI et par le build de l'image web).
//
// Motif DRAFT : decision de l'orchestrateur du 2026-12-08 (le motif initial /DRAFT/ etait trop large : il attrapait la cle de regle
// d'API PAY-AGG-DRAFT-OPEN de la console, qui n'a rien d'un texte juridique ; ce n'est pas un affaiblissement du controle).
//   (1) l'en-tete de l'anglais (« DRAFT — to be reviewed ... ») et ses variantes : interdit dans TOUT dist/ ;
//   (2) le mot DRAFT isole (sensible a la casse, ni suivi de « - » ni de « _ ») : interdit dans les chunks des pages legales
//       (Legal-*.js), la ou seul un texte juridique peut le porter.
// Tous les autres motifs restent stricts sur tout dist/.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const STRICT = [
  /A VALIDER/,
  /PROJET/,
  /DRAFT\s*[—–-]+\s*to be/,
  /SEC-0\d/,
  /Q-SEC/,
  /Q-RET/,
  /Ne pas publier/,
  /Do not publish/,
  /Version propos/,
  /Proposed version/,
];
const LEGAL_CHUNK = /^Legal-.*\.js$/;
const LEGAL_ONLY = [/\bDRAFT\b(?![-_])/];
const dir = process.argv[2] ?? 'dist';

function walk(d) {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const bad = [];
let scanned = 0;
for (const f of walk(dir).filter((x) => /\.(js|css|html|map|json|webmanifest)$/.test(x))) {
  scanned++;
  const text = readFileSync(f, 'utf8');
  for (const re of STRICT) if (re.test(text)) bad.push(`${f} : ${re}`);
  if (LEGAL_CHUNK.test(basename(f))) for (const re of LEGAL_ONLY) if (re.test(text)) bad.push(`${f} : ${re} (chunk des pages legales)`);
}
if (scanned === 0) {
  console.error(`check-public-bundle : aucun fichier dans ${dir}`);
  process.exit(1);
}
if (bad.length > 0) {
  console.error('check-public-bundle : texte interne dans le bundle public :\n' + bad.join('\n'));
  process.exit(1);
}
console.log(`check-public-bundle : ${scanned} fichiers, aucun texte interne.`);
