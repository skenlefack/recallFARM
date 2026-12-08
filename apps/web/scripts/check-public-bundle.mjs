// Controle du JavaScript public apres `vite build` : aucun texte interne (en-tete « PROJET », balises [A VALIDER] et leurs notes,
// references SEC-0x / Q-SEC) ne doit sortir dans dist/. Lance par `npm run build` (donc par la CI et par le build de l'image web).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FORBIDDEN = [/A VALIDER/, /PROJET/, /DRAFT/, /SEC-0\d/, /Q-SEC/, /Q-RET/, /Ne pas publier/, /Do not publish/, /Version propos/, /Proposed version/];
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
  for (const re of FORBIDDEN) if (re.test(text)) bad.push(`${f} : ${re}`);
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
