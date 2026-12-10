# ADR-024 — Photo de preuve d'une tache de parcours (mobile)

Statut : PROPOSE par l'architecte (2026-12-10). Decision du PO : D-17 P-13 point 5 (photo envoyee au retour du reseau,
compressee a 300 Ko au plus, conservee 2 ans). Contrat : `docs/contracts/parcours.openapi.json` (`TaskEntryDto.proof_ref`,
`x-media.proof_photo`). Agents : mobile-socle (MS-PARC-01, depot et file d'envoi), mobile-ecrans (ME-PARC-01, bouton).

## Contexte
Une realisation de tache peut porter une preuve facultative (photo d'un pediluve, d'un registre, d'un flacon). Telephones
Android d'entree de gamme (2 Go de RAM), 2G intermittente, donnees personnelles possibles sur la photo (visages,
plaques) : rien ne doit sortir du stockage prive de l'application, et la saisie ne doit jamais attendre le reseau.

## Options
1. **`camera`** (plugin officiel, apercu dans l'application). Exige la permission `CAMERA`, du code d'apercu, plus de RAM ;
   rejete pour un besoin ponctuel.
2. **`image_picker`** (plugin officiel flutter.dev) : delegue la prise de vue a l'application photo du systeme
   (`ACTION_IMAGE_CAPTURE`) et le choix d'une image existante au selecteur systeme (Photo Picker, Android 11+ via les
   services Google Play, natif en 13+). **Retenu.**
3. **`file_selector`** seul : pas de prise de vue directe ; rejete.
Compression : **`image`** (Dart pur, **deja une dependance** de `apps/mobile`, sans code natif) execute dans un isolat
(`compute`), plutot que `flutter_image_compress` (natif, plus rapide, mais dependance native de plus). Si la mesure sur
l'appareil de reference depasse 3 s pour une photo de 12 Mpx, une revision de cet ADR pourra retenir `flutter_image_compress`.

## Decision
- Dependance nouvelle : `image_picker` (version stable la plus recente compatible Flutter 3.24+, verifiee par
  `flutter pub outdated` et osv au moment de l'ajout). Aucune autre.
- **Permissions Android minimales** : aucune permission `CAMERA` declaree par l'application (la prise de vue passe par
  l'intention systeme ; declarer `CAMERA` sans s'en servir ferait echouer l'intention) ; aucune permission de stockage
  (`READ_MEDIA_IMAGES`, `READ_EXTERNAL_STORAGE`) : le selecteur systeme donne un acces ponctuel a l'image choisie. Le
  manifeste fusionne est verifie par un test (liste des permissions attendue).
- **Traitement** : redimensionnement au plus a 1 280 px de cote, JPEG qualite decroissante (85, 75, 65, 55) jusqu'a
  **300 Ko au plus** (`x-media.proof_photo.max_bytes` = 307 200) ; metadonnees EXIF supprimees (position GPS, appareil) ;
  au-dela apres la qualite 55, refus avec un message simple (« Photo trop lourde, reprenez-la de plus pres »).
- **Stockage** : le fichier compresse est ecrit dans le dossier **prive** de l'application
  (`getApplicationSupportDirectory()`, jamais le stockage externe ni la galerie) ; le fichier temporaire du selecteur est
  supprime aussitot ; la reference (`proof_ref` local, taille, empreinte SHA-256) est en base SQLCipher. Le fichier lui-meme
  n'est pas chiffre par SQLCipher : il reste dans le bac a sable prive de l'application (chiffrement du disque Android).
- **Envoi** : file d'envoi propre aux medias, au retour du reseau, en arriere-plan, jamais bloquante pour la realisation
  (l'entree part sans attendre, `proof_ref` est complete a la confirmation) ; reprise par morceaux si le serveur le
  permet, sinon nouvel essai entier ; **suppression du fichier local apres accuse de reception du serveur**.
- **Conservation** : 2 ans au serveur (stockage objet, lien signe a la demande), puis purge du media ; `proof_ref` reste
  dans l'entree (« photo expiree »). Inscription au registre des traitements (finalite : preuve de realisation d'une
  tache ; destinataires : la ferme, et la Structure seulement sous consentement, jamais en agregat).

## Consequences
- Une dependance de plus (plugin officiel, maintenu) ; taille de l'APK a remesurer (budget < 25 Mo).
- Mesures obligatoires par mobile-socle : temps de compression d'une photo de 12 Mpx sur l'appareil de reference, memoire
  maximale pendant la compression, taille de l'APK avant et apres.
- Securite (securite-conformite) : test du manifeste sans `CAMERA` ni permission de stockage ; aucun chemin public ;
  EXIF retire (test sur une photo geolocalisee).
