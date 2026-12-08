# Politique de confidentialité de RecallFarm

**PROJET — à faire relire par un juriste et par le délégué à la protection des données avant publication. Ne pas publier en
l'état.** Version proposée : `confidentialite-2026-12` (statut `brouillon`). Les balises [A VALIDER : ...] sont à traiter puis
à retirer ; les renvois « (T-xx) » au registre des traitements (T-13 et T-14 sont proposés, pas encore au registre)
peuvent rester ou être retirés au choix du juriste. Conditions
de publication : `docs/legal/README.md`.

---

## 1. En bref

- Nous utilisons vos données pour faire marcher votre compte, votre élevage et vos rappels. Nous ne les vendons pas et ne
  faisons pas de publicité.
- Vos rappels par SMS et e-mail, le partage avec une coopérative ou un vétérinaire, et la contribution à la surveillance
  sanitaire : **seulement si vous l'acceptez**, et vous pouvez arrêter à tout moment.
- Les statistiques de surveillance sont **toujours regroupées** (au moins 5 fermes) : jamais une donnée qui vous identifie.
- Nos e-mails passent par Postmark, un prestataire situé **aux États-Unis**.
- Vous pouvez voir, corriger, exporter et supprimer vos données, dans l'application (« Mes données ») ou en nous écrivant.

## 2. Qui est responsable de vos données

Le responsable du traitement est [A VALIDER : raison sociale, forme juridique, adresse du siège, numéro d'immatriculation].

Délégué à la protection des données (DPO) : [A VALIDER : nom ou fonction, adresse e-mail dédiée, adresse postale ; il doit aussi
être joignable depuis l'application (exigence EF-CMP-04)].

## 3. Les données que nous utilisons, pourquoi, et combien de temps

Pour chaque usage, nous indiquons ce qui nous permet de le faire (« base ») : le **contrat** (ce qu'il faut pour vous rendre le
service que vous avez demandé), votre **consentement** (que vous pouvez retirer), une **obligation légale**, ou notre **intérêt
légitime** (un besoin raisonnable, qui ne doit pas l'emporter sur vos droits). [A VALIDER : la loi n° 2024/017 (intitulé exact à confirmer) relative à la
protection des données à caractère personnel au Cameroun reconnaît-elle l'intérêt légitime comme base autonome ? Sinon,
requalifier les lignes concernées.]

### 3.1 Votre compte et votre connexion (T-01)

- **Données** : numéro de téléphone, adresse e-mail, nom (facultatif), langue, pays (déduit de l'indicatif), mot de passe
  (gardé sous une forme qu'on ne peut pas relire), dates de confirmation de l'adresse et du numéro, état du compte.
- **Pourquoi** : créer votre compte, vous connecter, vous envoyer les liens de confirmation (valables 24 heures) et de nouveau
  mot de passe (valables 1 heure), vous informer sur votre essai, votre formule ou une suppression prévue de votre compte.
- **Base** : le contrat.
- **Durée** : tant que votre compte existe. Après une demande de suppression : 30 jours (pendant lesquels vous pouvez annuler),
  puis votre nom, votre numéro et votre adresse sont effacés.

Si une adresse e-mail est confirmée par quelqu'un d'autre que vous, elle est retirée de votre compte (vous recevez un message).

### 3.2 Inscription et essai gratuit unique (T-14, proposé)

- **Données** : votre demande d'inscription (numéro, adresse, nom, langue, choix de consentement, mot de passe sous forme
  illisible) ; une **empreinte illisible** de votre numéro et de votre adresse e-mail ; des compteurs techniques liés à votre
  adresse IP, votre numéro et votre adresse pour freiner les abus.
- **Pourquoi** : créer votre compte, offrir l'essai gratuit **une seule fois** par personne, numéro et adresse, et protéger le
  service contre les inscriptions en masse.
- **Base** : le contrat (règle « un essai par personne » des conditions d'utilisation) ; à défaut, notre intérêt légitime à
  lutter contre la fraude. [A VALIDER : base retenue par le DPO.]
- **Durée** : demande d'inscription : **24 heures**, même si le compte est créé. Compteurs : **24 heures au plus**. Empreintes :
  **24 mois** après la plus tardive de ces dates : fin de votre essai, suppression de votre compte. Une empreinte est calculée
  avec une clé secrète gardée hors de la base de données : sans cette clé, on ne peut pas retrouver votre numéro. Les empreintes
  restent après la suppression du compte, sans lien lisible avec vous. [A VALIDER : la purge à 24 mois n'existe pas encore
  (SEC-01-R7) ; à livrer avant publication.]

L'empreinte de votre numéro n'est créée que lorsque ce numéro a été prouvé (par un code reçu par SMS) : un numéro non prouvé
n'en reçoit aucune. Dans l'application mobile, un compte créé par code SMS reçoit l'essai à sa création.

### 3.3 Votre élevage (T-02)

- **Données** : nom et lieu de la ferme (localité, position GPS si vous la saisissez), nom du gérant, animaux et lots, soins et
  vaccinations, rappels, journal, stocks, ventes et dépenses (y compris les noms de clients et fournisseurs que vous saisissez),
  notes, réglages d'alerte et coordonnées de la personne d'astreinte que vous désignez ; pour un chien, numéro de puce et photo ;
  si vous reliez un capteur, ses mesures (température, etc.).
- **Pourquoi** : tenir votre élevage, calculer vos rappels, vous alerter.
- **Base** : le contrat. [A VALIDER : le registre actuel indique « intérêt légitime (surveillance sanitaire) » ; nous proposons
  le contrat, voir README, écart E-03.]
- **Durée** : tant que votre compte existe. À la suppression du compte, vos fermes sont fermées et vidées de ce qui identifie une
  personne : nom de la ferme remplacé, lieu, GPS, nom du gérant, notes, noms des clients et fournisseurs et coordonnées
  d'astreinte effacés. Les fiches d'élevage qui restent ne contiennent plus votre nom ni votre numéro. [A VALIDER : le registre
  indique « 5 ans » sans point de départ ; durée de ces fiches à fixer (Q-RET-01). Aujourd'hui le numéro de puce et la photo d'un
  chien, et les mesures des capteurs, ne sont pas effacés à la suppression et n'ont aucune durée (écarts E-15, E-19).]

**Réponses par SMS ou USSD.** Si vous confirmez un rappel par SMS ou par code USSD, ou déclarez une mortalité par code USSD, nous
utilisons votre numéro pour retrouver votre compte et enregistrer l'action ; le message reçu n'est pas gardé à part. [A VALIDER : vérifier ce que
gardent l'opérateur et nos journaux (écart E-19).]

**Certificats.** Si vous remettez un certificat de vaccination avec un code QR, en scannant le code, on voit le nom de l'animal,
l'espèce, la maladie, la date et la validité ; le certificat porte seulement vos initiales (et un numéro de puce masqué),
jamais votre nom complet ni votre numéro.

Si vous saisissez les coordonnées d'autres personnes (client, fournisseur, astreinte), informez-les.

### 3.4 Rappels par SMS et par e-mail (T-03)

Si vous l'acceptez (case « Recevoir mes rappels par SMS et e-mail »), nous vous envoyons les rappels de vaccins et de soins
prévus pour vos animaux. [A VALIDER : libellé de case à livrer (aujourd'hui « J'accepte de recevoir des rappels par SMS. » sur le
site, « Recevoir des SMS » sur le mobile) ; envoi par e-mail à livrer (D-14).] Ils partent par e-mail si votre adresse est confirmée ; sinon, ou si l'e-mail n'arrive pas, par SMS si
votre formule le permet. Le message contient le nom de la maladie ou du soin, l'animal ou le lot concerné et la date prévue.
Nous n'envoyons aucun SMS à un numéro qui n'a pas été prouvé. [A VALIDER : fonction à livrer, NT-01.]

- **Base** : votre consentement. Vous pouvez arrêter à tout moment dans l'application (Mes données) : l'arrêt vaut pour les SMS
  et les e-mails, dès l'envoi suivant. Les rappels restent visibles dans l'application.
- **Durée** : voir 3.6.

### 3.4 bis Messages WhatsApp

La case « Recevoir des rappels par WhatsApp » est proposée à l'inscription et dans l'application. Si vous l'acceptez, des rappels
pourraient vous être envoyés par WhatsApp, un service de Meta, qui recevrait votre numéro et le texte du message.

- **Base** : votre consentement, retirable dans l'application (Mes données).
- **Durée** : traces des messages comme en 3.6 (24 mois).
- [A VALIDER : aucun envoi par WhatsApp n'existe aujourd'hui ; entité Meta destinataire, pays de traitement et garanties du
  transfert ; garder la case ou la retirer avant publication (Q-SEC02-06, écart E-12).]

### 3.5 Alertes graves (T-13, proposé)

Quand une règle d'alerte de votre ferme détecte un problème grave (par exemple une mortalité ou une mesure de capteur anormale),
nous vous prévenons dans l'application, et aussi par e-mail et par SMS, parce que c'est le service d'alerte que vous utilisez.
Si vous avez désigné une personne d'astreinte, elle peut aussi recevoir l'alerte. [A VALIDER : alertes par e-mail à livrer (D-14).]

- **Base** : le contrat ; à défaut, notre intérêt légitime à protéger vos animaux.
- **Vous pouvez refuser** ces e-mails et SMS d'alerte dans Réglages ; l'alerte reste affichée dans l'application.
  [A VALIDER : ce réglage n'existe pas encore (constat EM-05) ; ce paragraphe ne se publie qu'avec lui.]

### 3.6 Traces des messages envoyés

- Nous gardons la trace des SMS et e-mails de rappel et d'alerte **24 mois**, puis nous effaçons le numéro et le texte ; votre
  adresse e-mail n'y est pas copiée.
- La trace des autres e-mails (inscription, connexion, essai, avis sur le compte) est gardée **90 jours**, sauf l'avis qui
  annonce la suppression d'un compte gratuit : **12 mois**. [A VALIDER : purge à 90 jours et effacement à la suppression à livrer
  (EM-09).]
- Postmark garde le contenu des e-mails pendant une durée courte fixée dans notre compte [A VALIDER : durée réglée (OPS-EM-01) ;
  45 jours par défaut chez Postmark selon sa documentation, à vérifier dans le compte]. Si une adresse est refusée définitivement
  par sa boîte (rebond), Postmark garde cette adresse dans sa liste de blocage pour ne plus y écrire.
- Si vous supprimez votre compte, votre numéro et votre adresse sont retirés de ces traces.
- **Base** : celle du message concerné (3.1, 3.4 ou 3.5) ; garder une trace nous permet de répondre si un message n'est pas
  arrivé.

### 3.7 Paiements (T-04)

- **Données** : numéro de téléphone qui paie, montant et monnaie, formule, moyen de paiement, référence et statut donnés par le
  prestataire. Les informations demandées pour un paiement par carte sont transmises au prestataire et **jamais gardées** par
  RecallFarm. Nous ne connaissons jamais votre code secret mobile money.
- **Pourquoi** : encaisser votre formule, l'activer, traiter un problème ou un remboursement, tenir notre comptabilité.
- **Base** : le contrat, puis l'obligation légale de garder les pièces comptables.
- **Durée** : **10 ans** [A VALIDER : durée légale de conservation des pièces comptables applicable]. Si vous supprimez votre
  compte, le numéro est remplacé par un identifiant sans signification ; montant, date et référence restent. [A VALIDER : la
  réponse brute du prestataire peut encore contenir le numéro (question Q-RET-01, suite).]

### 3.8 Partage avec une organisation ou un vétérinaire (T-06)

- **Données** : vos fermes, votre cheptel et vos indicateurs, pour les fermes que vous choisissez.
- **Pourquoi** : permettre à votre coopérative, à votre organisation ou à votre vétérinaire de vous suivre.
- **Base** : votre consentement, donné organisation par organisation. Vous pouvez le retirer à tout moment dans l'application
  (Mes données) : l'accès s'arrête aussitôt.
- **Durée** : tant que dure ce partage. Les téléphones des personnes qui n'ont plus accès effacent vos fermes à leur prochaine
  synchronisation ; nous gardons pour cela la liste des fermes qu'elles ont pu voir, sans nom ni numéro, jusqu'à 35 jours après la
  fermeture de leur compte, et au plus 5 ans après la suppression d'une ferme (T-12). [A VALIDER : durée provisoire (Q-RET-02).]

### 3.9 Surveillance sanitaire, toujours regroupée (T-05)

Si vous l'acceptez (case « Contribuer anonymement à la surveillance sanitaire »), vos données peuvent compter dans des
statistiques sur les maladies animales destinées aux services vétérinaires.

- Ces statistiques sont **toujours regroupées** : une case (zone, période, maladie) qui compte **moins de 5 fermes** n'est jamais
  montrée. Aucun nom, numéro ni lieu précis.
- Si vous retirez votre accord, vos données ne comptent plus dans les statistiques calculées ensuite. [A VALIDER : à livrer avec
  le premier calcul destiné aux services vétérinaires (écart E-04).]
- **Base** : votre consentement. **Durée** des statistiques regroupées : 10 ans (elles ne permettent plus de vous identifier).
- Aujourd'hui, aucune statistique n'est encore envoyée aux services vétérinaires ; un envoi n'aura lieu qu'après la signature
  d'une convention avec le service concerné. [A VALIDER : vérifier au moment de la publication.]

Les coopératives que vous avez acceptées voient aussi des taux de couverture vaccinale, avec la même règle des 5 fermes.

### 3.10 Exports de vos données (T-10)

Quand vous demandez un export, le fichier est prêt au plus tard sous 72 heures. Il est gardé
**7 jours**, puis effacé avec son lien ; il est effacé aussitôt si vous supprimez votre compte. Base : votre droit d'accès et de
portabilité.

### 3.11 Sécurité du service (T-08, T-09)

- **Journal des actions sensibles** (suppressions, exports, imports, changements de membres, accès du support) : identifiants,
  rôle, date ; **sans nom ni numéro** ; gardé **5 ans**, pour pouvoir dire qui a fait quoi.
- **Journaux techniques du serveur** : numéro et adresse masqués, jamais de mot de passe ni de lien ; gardés **14 jours**.
  [A VALIDER : les journaux bruts des conteneurs et du serveur web (adresse IP, numéro en clair possible) n'ont ni masquage ni
  durée fixée (écart E-16).]
- **Sauvegardes** : copie chiffrée de toute la base, gardée **35 jours**. Une donnée supprimée reste dans les sauvegardes jusqu'à
  leur expiration ; si nous devions un jour restaurer une sauvegarde, nous referions d'abord toutes les suppressions demandées.
- **Base** : notre intérêt légitime à protéger le service et vos données, et notre obligation de sécurité.

### 3.12 Mesure d'usage de l'application (T-07)

- **Données** : quelques événements d'usage (ouverture de l'application, synchronisation terminée, formule choisie…), liés à
  votre compte et à un identifiant illisible de votre téléphone.
- **Pourquoi** : comprendre ce qui marche et améliorer le service. **Base** : notre intérêt légitime.
- **Durée** : **24 mois**, et effacés si vous supprimez votre compte.
- [A VALIDER : le registre dit « événements anonymisés » alors qu'ils sont liés au compte (écart E-01) ; aucune application
  n'en envoie aujourd'hui ; un moyen de s'y opposer doit exister avant la première mesure.]

### 3.13 Demande de contact sur le site (T-11)

Si vous demandez à être rappelé par un conseiller : nom, numéro, empreinte de votre adresse IP (contre les abus). Base : votre
demande. Durée : **13 mois** [A VALIDER : durée provisoire (Q-RET-01)].

### 3.14 Preuves de vos choix

Nous gardons chaque consentement donné ou retiré (date, version du texte affiché, moyen utilisé), pour pouvoir prouver vos
choix. Ces preuves restent après la suppression du compte. [A VALIDER : durée (proposition : 5 ans après la fin du compte,
question Q-RET-01, suite).]

## 4. Qui reçoit vos données

- **L'équipe RecallFarm**, seulement les personnes qui en ont besoin, avec des droits limités et journalisés.
- **Les personnes que vous choisissez** : votre coopérative ou organisation, votre vétérinaire, votre personne d'astreinte.
- **Les services vétérinaires** : jamais vos données individuelles, seulement des statistiques regroupées (3.9).
- **Nos prestataires**, qui agissent pour notre compte et seulement pour ce service :
  - l'hébergeur de nos serveurs et de nos sauvegardes : [A VALIDER : nom et pays de l'hébergeur de production (décision D-01) ;
    la recette actuelle, à données fictives, est chez Infomaniak en Suisse] ;
  - **Postmark**, service d'ActiveCampaign LLC, aux **États-Unis**, pour les e-mails [A VALIDER : entité contractante exacte à
    lire dans l'accord de traitement de Postmark] ;
  - un opérateur SMS : [A VALIDER : nommer MboaSMS ou rester générique ; pays où il traite les numéros (Q-SEC01-03)] ;
  - un prestataire de paiement et les opérateurs de mobile money : [A VALIDER : nommer l'agrégateur (NOKASH) et son pays de
    traitement].
- **Les autorités**, si la loi nous y oblige.

Nous ne vendons pas vos données et ne les utilisons pas pour de la publicité.

## 5. Données envoyées hors du Cameroun

Les e-mails (connexion, confirmation d'adresse, rappels, alertes, avis sur votre essai ou votre compte) passent par Postmark,
aux États-Unis. [A VALIDER : les e-mails de rappel et d'alerte sont à livrer (D-14).] Postmark reçoit votre adresse e-mail et le texte du message, uniquement pour l'envoyer ; il agit pour notre
compte, selon un accord de traitement des données. Ce transfert hors du Cameroun a été décidé par RecallFarm avec ces
garanties. Nos e-mails ne contiennent ni votre numéro de téléphone ni votre mot de passe.

[A VALIDER : (1) référence de l'autorisation ou de la démarche auprès de l'autorité de protection des données (constat EM-01) ;
(2) accord de traitement de Postmark accepté et archivé ; (3) mention des autres transferts éventuels : hébergeur si hors du
Cameroun, opérateur SMS, prestataire de paiement.]

## 6. Comment nous protégeons vos données

- Connexions chiffrées entre l'application, le site et nos serveurs.
- Mot de passe jamais gardé en clair ; liens de connexion à usage unique et de courte durée.
- Sur votre téléphone, les données de l'application sont gardées dans une base chiffrée.
- Sauvegardes chiffrées ; accès aux serveurs réservé à quelques personnes ; actions sensibles journalisées.
- Les messages envoyés à un numéro qui a pu changer de propriétaire (préavis de suppression) ne contiennent aucune donnée de votre
  compte et aucun lien qui ouvrirait votre compte.
- En cas de violation de données qui vous expose à un risque, nous prévenons l'autorité et les personnes concernées dans les
  délais prévus par la loi. [A VALIDER : délais légaux et autorité.]

## 7. Vos droits et comment les exercer

- **Voir** vos données : dans l'application ; ou demandez un export.
- **Corriger** vos données : dans l'application (profil, fiches) ; sinon écrivez-nous. En lecture seule, seuls votre nom, votre
  langue, votre adresse e-mail et votre mot de passe se corrigent dans l'application ; pour corriger une fiche de ferme, écrivez au
  DPO. [A VALIDER : la correction d'une donnée personnelle peut-elle dépendre du paiement ? (Q-SEC02-07, écart E-17).]
- **Récupérer** vos données (export) : dans l'application, « Mes données », « Exporter mes données » (fichier prêt au plus tard sous 72 heures, lien valable 7 jours).
- **Supprimer** votre compte : dans l'application, « Mes données », « Supprimer mon compte » : suppression 30 jours plus tard, annulable pendant ce délai. [A VALIDER : aujourd'hui la demande se confirme par un code SMS, impossible pour un compte créé sur le site (numéro non prouvé), qui ne peut pas non plus se connecter à l'application actuelle ; confirmation par mot de passe et connexion mobile par mot de passe à livrer (BE-MDP-08, MOB-MDP-01, écart E-11) ; d'ici là, demande écrite au DPO.]
- **Retirer un consentement** (rappels, partage, surveillance) : dans l'application, « Mes données » : effet immédiat pour la suite.
- **Refuser les e-mails et SMS d'alerte** : dans l'application, « Réglages » [A VALIDER : réglage à livrer, EM-05].
- **Vous opposer** à un usage fondé sur notre intérêt légitime : écrivez au DPO (article 2).
- **Toute autre demande**, ou si vous n'avez pas l'application : écrivez au DPO (article 2). [A VALIDER : délai de réponse légal.]

Retirer un consentement ne remet pas en cause ce qui a été fait avant. En lecture seule, tous ces droits restent possibles, sauf la
correction des fiches de ferme dans l'application (voir « Corriger »).
Sur le site recallfarm.com, l'espace éleveur n'existe pas encore : utilisez l'application ou écrivez-nous. Pour une demande
écrite, nous pouvons vous demander de prouver que le compte est le vôtre.

Si vous pensez que vos droits ne sont pas respectés, vous pouvez saisir l'autorité de protection des données de votre pays.
[A VALIDER : nom et coordonnées de l'autorité camerounaise compétente.]

## 8. Mineurs

RecallFarm s'adresse aux éleveurs adultes. En acceptant les conditions d'utilisation, vous déclarez être majeur(e) ou agir
avec l'accord de votre représentant légal. Nous ne demandons aucune date de naissance. [A VALIDER : hypothèse Q-SEC01-04 et âge
de la majorité applicable.]

## 9. Site web et téléphone : ce qui est enregistré sur votre appareil

- **Pages éleveurs du site recallfarm.com** (inscription, connexion, mot de passe oublié) : aucun cookie publicitaire ni outil de
  mesure d'audience. Quand vous vous connectez, votre session est gardée en mémoire seulement : elle disparaît quand vous fermez
  l'onglet. Une seule valeur est écrite dans le stockage du
  navigateur : le mot « site », pour vous ramener à la bonne page après « Mot de passe oublié » ; elle ne contient ni identifiant
  ni secret. [A VALIDER : revérifier au moment de la publication (Q-WEB-MDP-10) ; l'espace éleveur web prévu pourra changer
  cela.]
- **Console d'administration du site** (réservée à l'équipe RecallFarm et aux gestionnaires d'organisation) : la session y est
  gardée dans le stockage du navigateur (localStorage) jusqu'à la déconnexion ; un paiement en cours y est aussi suivi (numéro masqué ;
  numéro complet seulement le temps de l'onglet, en sessionStorage). [A VALIDER : à garder en mémoire comme les pages éleveurs (écart E-20, ADR-019).]
- **Application mobile** : vos données sont gardées sur le téléphone, dans une base chiffrée, pour fonctionner sans réseau.
  Elles sont effacées si vous désinstallez l'application. [A VALIDER : la sauvegarde Android (compte Google) n'est pas désactivée
  dans l'application ; à couper ou à décrire ici (écart E-18).]

## 10. Changements de cette politique

Chaque version porte un numéro ; la version en vigueur est toujours consultable dans l'application et sur le site. Quand un
changement touche un consentement que vous avez donné (par exemple un nouveau destinataire), nous vous redemandons votre accord.

## 11. Nous contacter

[A VALIDER : adresse e-mail du DPO, adresse postale, et écran de l'application où ces coordonnées apparaissent (EF-CMP-04).]
