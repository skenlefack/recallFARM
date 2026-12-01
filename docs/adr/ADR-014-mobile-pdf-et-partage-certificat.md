# ADR-014 — Mobile : `pdf` (PDF sur le telephone) et `share_plus` (feuille de partage) pour le certificat EF-VAC-06

## Statut
PROPOSE, a valider par l'architecte (lot EF-VAC-06, vague 8, 2026-12-01). A valider par l'architecte.

## Contexte
EF-VAC-06 : certificat de vaccination en PDF, partageable et consultable hors ligne. Le PDF doit donc etre
produit sur le telephone, depuis les donnees locales, sans reseau. Le QR reste signe par l'API (cle Ed25519
privee uniquement cote serveur) : il est telecharge une fois (`GET /health-events/:id/certificate.json`),
mis en cache, puis reutilise tel quel dans le PDF ; `GET /certificates/verify` le verifie.

## Decision
Deux dependances Dart, ni l'une ni l'autre n'utilise de generation de code (pas de build_runner) :

| Paquet | Role | Licence | Poids |
|---|---|---|---|
| `pdf` ^3.11 (DavBfr) | construire le PDF (A5, texte, QR via `barcode`) en Dart pur | Apache-2.0 | Dart pur ; embarque ses dependances Dart pures (`barcode` Apache-2.0, `image`/`archive` MIT, `bidi`/`posix`/`path_parsing` MIT, `xml` MIT) ; pas de `.so`. Polices : celles deja embarquees (IBM Plex, ADR-008), aucune police ajoutee |
| `share_plus` ^10 (fluttercommunity) | feuille de partage Android (`ACTION_SEND`, FileProvider) | BSD-3-Clause | plugin Android de quelques Ko, pas de bibliotheque native |

Poids de l'APK : NON MESURE (le build Gradle n'a pas pu tourner dans l'environnement de la vague 8 : plugin Android
non resolu hors reseau). A mesurer sur un build release `--split-per-abi` (cible ENF-PER-04 < 25 Mo) et a consigner au
README mobile §9 ; l'impact attendu est de l'ordre de 0,3 a 0,6 Mo en arm64, a verifier.

Non retenus : `printing` (apercu, impression ; tire des plugins natifs et PDFium, plusieurs Mo) ; un PDF genere par l'API
puis telecharge (inutilisable hors ligne : contraire a EF-VAC-06 et a « hors ligne d'abord »).

## Consequences
- Le PDF API (`GET /health-events/:id/certificate`) est conserve : il sert les clients sans generateur local (web, courtier de
  support, impression par un veterinaire). Il porte le meme QR (URL de verification) et les memes donnees non personnelles.
  Il ne contient pas le nom de l'exploitation (peut etre un nom de personne, GOV-06).
- Le PDF mobile ne contient jamais le telephone ; le proprietaire n'y figure que par ses initiales (le PDF serveur aussi),
  et la puce y est masquee. La charge signee du QR ne contient ni puce ni donnee du proprietaire (lisible en base64url dans l'URL).
  Decision des initiales : Q-CERT-01 (docs/plan/questions.md).
- Le PDF est ecrit dans `<tmp>/certs/`, partage par son chemin puis supprime ; la copie que `share_plus` fait dans `<cache>/share_plus` n'est PAS supprimee juste apres le partage (l'application cible peut encore la lire) : elle est purgee a la deconnexion seulement, via `getTemporaryDirectory()` (sur Android `getCacheDir()`, different de `Directory.systemTemp` = `code_cache`). Dependance directe ajoutee : `path_provider` ^2.1.5 (BSD-3, officielle flutter.dev, deja dans le graphe via `share_plus` : aucun paquet nouveau dans l'APK) ; le dossier est purge a la deconnexion.
- `image` est fige a `<4.11.0` (pubspec) : retirer le plafond quand `pdf` >= 3.13 relachera sa borne sur `archive`.
- Retour arriere : retirer les deux dependances et `certificate_pdf.dart` ; le QR et la copie du lien restent.
