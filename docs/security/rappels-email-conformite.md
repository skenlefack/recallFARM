# Rappels par e-mail (D-14) : conformité loi 2024/017 — SEC-EM-01

Auteur : securite-conformite. Date : 2026-12-08. Lot : P1.4-email (`docs/plan/lots/P1.4-email.md`, ligne SEC-EM-01).
Sources : D-14 points 4 et 5 ; D-11 point 14 et sa note de levée ; Q-D14-01 et Q-D14-04 (TRANCHÉES), Q-ESSAI-22 (TRANCHÉE) ;
`docs/contracts/rappels-email.spec.json` 1.0.0 (`contact.consent`, `scheduler.consent_filter`, `alerts.legal_basis`) ;
`apps/api/src/users/data-registry.ts` (T-03) ; `docs/security/modele-menace-inscription-purge.md` §12 et §13 ; loi camerounaise
n° 2024/017 (lecture de principes : consentement libre, spécifique et éclairé, information préalable, finalité, minimisation,
durée limitée, sécurité, droits des personnes, encadrement des transferts hors du pays).

Réserve, la même qu'au modèle de menace SEC-01 §12 : les **numéros d'articles** de la loi 2024/017 et la procédure exacte de
l'autorité de protection des données sont **à confirmer par le DPO ou un juriste** (SEC-02). Les textes ci-dessous n'en citent
aucun et restent valides quelle que soit la numérotation.

Destinataires des textes : BE-EM-03 (registre, §1), WEB-EM-01 et ME-EM-01 (libellés, §2), SEC-02 et le publieur des textes
de `GET /v1/legal/texts` (politique de confidentialité, §3), architecte et iot-edge (alertes, §5).

---

## 0. Conclusions en bref

1. **T-03** devient « Rappels vaccinaux par SMS et e-mail » : base légale consentement (`messages_sms`, élargi à tous les canaux
   de rappel), destinataires RecallFarm, opérateur SMS, Postmark ; transfert vers les États-Unis encadré (§1). Texte prêt à
   coller pour BE-EM-03.
2. **Libellé** : « Recevoir mes rappels par SMS et e-mail » / « Get my reminders by SMS and e-mail », avec une phrase
   d'information courte qui nomme Postmark et les États-Unis (§2). Le changement exige une **nouvelle version** de la politique
   de confidentialité (les consentements portent `text_version` = version de la politique).
3. **Politique de confidentialité** : trois paragraphes fr et en (§3).
4. **Re-information** : en principe, un consentement donné « par SMS » ne couvre pas un nouvel envoi par e-mail via un
   nouveau destinataire situé hors du pays : il faudrait **redemander** l'accord, pas seulement informer. **En fait, personne
   n'est concerné** (aucun `messages_sms` accordé en production, base de recette fictive) : aucune campagne. Une seule
   condition, vérifiable : un décompte en lecture seule à la mise en service (§4).
5. **Alertes critiques** : hypothèse de l'architecte **confirmée sur le résultat** (aucun consentement exigé, même règle pour
   l'e-mail et le SMS, opposition possible dans les réglages, l'opposition coupe les deux canaux ensemble), **corrigée sur le
   fondement** : exécution du contrat d'abord, intérêt légitime (sécurité des animaux) en second ; la « santé publique » n'est
   pas un fondement que RecallFarm peut invoquer. Ce qu'il faut stocker : §5.3.
6. **Points bloquants pour la mise en service** : aucun critique ni élevé ouvert du fait de ce lot. Conditions de mise en
   service (moyen) : purge d'`outbound_emails` à 90 jours et effacement à la suppression du compte AVANT de publier T-03 et le
   §3 (EM-09) ; nouvelle version des textes publiée avant le premier e-mail de rappel, et décompte de mise en service qui sert
   de porte (EM-03) ; opposition aux alertes stockée avant les e-mails d'alerte en production (EM-05) ; Q-SEC-EM-01 tranchée
   avant de publier le §3 tel quel (EM-02). Une condition avant le pilote avec de vrais éleveurs : pièces du transfert
   archivées (EM-01). Voir §6.

---

## 1. Registre des traitements : T-03 (pour BE-EM-03)

### 1.1 Texte à appliquer

Même forme que le fichier (`id`, `purpose`, `legal_basis`, `data_categories`, `recipients`, `retention`), ASCII sans
apostrophe comme le reste du registre. Aucun champ nouveau : la vue `GET` du registre ne change pas de forme (pas de
changement de contrat). Le transfert est décrit dans `recipients`, la seule place lisible sans nouveau champ.

```ts
  {
    id: 'T-03', purpose: 'Rappels vaccinaux et de soins par SMS et e-mail (rappels du calendrier sanitaire, confirmation par reponse)',
    legal_basis: 'Consentement (messages_sms, rappels par SMS et e-mail ; retrait a tout moment dans Mes donnees, effet a l envoi suivant)',
    data_categories: ['telephone', 'adresse e-mail verifiee', 'rappels (maladie ou soin, animal ou lot, date prevue)', 'statut de livraison'],
    recipients: [
      'RecallFarm',
      'operateur SMS',
      'Postmark (ActiveCampaign LLC, Etats-Unis) : transfert hors du Cameroun de l adresse e-mail, de l objet et du texte du rappel ; garanties : feu vert ecrit du PO (D-14 point 5, 2026-12-08), accord de traitement des donnees (DPA) de Postmark, information et consentement de la personne',
    ],
    retention: 'Journal outbound_messages (SMS et e-mail de rappel) : 24 mois, puis numero et texte effaces ; l adresse e-mail n y est jamais copiee. Toute ligne outbound_emails : 90 jours apres queued_at (purge a livrer avant publication : EM-09). Chez Postmark : contenu des messages selon la retention du compte, reglee au plus court (OPS-EM-01) ; adresses en rebond definitif gardees dans sa liste de suppression. Effacement du compte (EF-CON-04) : numero et adresse retires des journaux aussitot',
  },
```

### 1.2 Justification des choix

- **Finalité** : on garde le mot « vaccinaux » demandé par la tâche et on ajoute « et de soins » parce que les plans de rappel
  du pack couvrent aussi les soins (vermifuges, etc.) ; une finalité plus étroite que l'usage réel serait inexacte.
- **Base légale** : le code de portée `messages_sms` est gardé (D-14 point 4, aucune migration) ; le texte entre parenthèses dit
  ce qu'il couvre désormais, pour que la personne qui lit le registre ne croie pas que le SMS seul est visé.
- **Destinataires** : « opérateur SMS » reste générique (le fournisseur est un paramètre : MboaSMS aujourd'hui, autre demain) ;
  Postmark est nommé parce qu'il est fixé par D-11 point 8 et parce que le transfert doit être identifiable. La localisation de
  MboaSMS reste à vérifier (Q-SEC01-03) : si elle traite hors du Cameroun, ajouter la même mention de transfert.
- **Garanties du transfert** : le feu vert du PO est une décision interne ; il ne remplace ni l'accord de traitement signé
  (ou accepté et archivé) avec Postmark, ni la démarche auprès de l'autorité que le PO s'est engagé à mener (D-11 point 14).
  Le registre cite les trois garanties réellement retenues ; la pièce manquante est suivie en EM-01 (§6).
- **Conservation**, établie à partir du code :
  - les e-mails de rappel sont journalisés dans `outbound_messages` (`rappels-email.spec.json` `scheduler.journal`) ;
    `MessagingService.send({channel: 'email'})` y écrit le **numéro du compte, jamais l'adresse** (`apps/api/CHANGELOG.md`,
    README API) ; la purge existante (`retention.service.ts`, 24 mois : numéro masqué, corps effacé) s'applique telle quelle ;
  - `outbound_emails` (90 jours après `queued_at`, Q-ESSAI-22) : **le code ne tient pas encore cette promesse** (aucune
    purge sur `queued_at` ; l'effacement du compte, `retention.service.ts` `executeDeletion`, n'anonymise que
    `outbound_messages` : `recipient_email` et `body` restent ; SEC-01-R4 et SEC-01-R7 ouvertes). Constat EM-09 : T-03, T-01 et
    le §3 ne se publient qu'une fois la purge et l'effacement livrés. C'est le journal d'IN-01 (inscription, essai, avis) ; il est cité
    dans T-03 seulement pour le cas où un e-mail de rappel y serait aussi écrit par l'adaptateur ; **l'exception de 12 mois
    (avis de préavis de purge) n'appartient pas à T-03** : le préavis est une information contractuelle sur le compte (D-11
    point 10, modèle SEC-01 §12.5), elle relève de T-01. Je recommande à BE-EM-03 d'ajouter à T-01 la phrase :
    `'Journal outbound_emails (inscription, essai, avis) : 90 jours apres queued_at ; avis de preavis de purge : 12 mois (Q-ESSAI-22)'`
    (voir aussi la demande SEC-01-R7 pour la purge elle-même) ;
  - Postmark garde le contenu des messages selon un réglage du compte (45 jours par défaut d'après sa documentation publique,
    **à vérifier dans le compte**) et garde les adresses en rebond définitif dans sa liste de suppression : les deux sont des
    durées hors de notre base, à documenter par l'exploitation (OPS-EM-01) et à régler au plus court utile au support.

### 1.3 Nouveau traitement pour les alertes critiques (pour BE-EM-03, après §5)

Les alertes critiques ne relèvent pas de T-03 (fondement différent, §5). Elles n'ont aujourd'hui aucune ligne au registre alors
que des SMS d'alerte partent déjà. Proposition (identifiant suivant libre : T-13) :

```ts
  {
    id: 'T-13', purpose: 'Alertes graves de la ferme (mortalite, capteur) par notification, e-mail et SMS, et escalade d astreinte',
    legal_basis: 'Execution du contrat (service d alerte choisi par l eleveur) ; a defaut interet legitime (securite des animaux) ; opposition possible dans Reglages (e-mail et SMS ensemble)',
    data_categories: ['telephone', 'adresse e-mail verifiee', 'telephone de la personne d astreinte', 'alerte (regle, valeur mesuree, ferme)', 'statut de livraison', 'choix d opposition date'],
    recipients: [
      'RecallFarm',
      'personne d astreinte designee par l eleveur (escalade de niveau 2)',
      'operateur SMS',
      'Postmark (ActiveCampaign LLC, Etats-Unis) : transfert hors du Cameroun de l adresse e-mail et du texte de l alerte ; memes garanties que T-03',
    ],
    retention: 'Journal outbound_messages : 24 mois, puis numero et texte effaces ; choix d opposition : duree du compte, efface avec lui (EF-CON-04)',
  },
```

---

## 2. Case de consentement et phrase d'information (pour WEB-EM-01 et ME-EM-01)

### 2.1 Textes

| Élément | fr | en |
|---|---|---|
| Libellé de la case `messages_sms` | Recevoir mes rappels par SMS et e-mail | Get my reminders by SMS and e-mail |
| Phrase d'information (sous la case, toujours visible) | Rappels de vaccins et de soins pour vos animaux. Par e-mail si votre adresse est confirmée, sinon par SMS si votre formule le permet. Les e-mails passent par Postmark, aux États-Unis. Vous pouvez arrêter quand vous voulez dans l'application (Mes données). | Vaccine and care reminders for your animals. By e-mail if your address is confirmed, otherwise by SMS if your plan includes it. E-mails go through Postmark, in the United States. You can stop at any time in the app (My data). |
| Message quand la case n'est pas cochée (mobile seulement, détail d'un rappel, ME-EM-01, repris de la spécification) | Rappels par SMS et e-mail désactivés : activez-les dans Mes données. | SMS and e-mail reminders are off: turn them on in My data. |

Règles :
- Case **non cochée par défaut**, séparée des CGU (modèle SEC-01 §12.1 inchangé) ; une case non cochée n'est jamais un retrait.
- Pas de « J'accepte » : le libellé dit ce que la personne obtient ; c'est la proposition de l'architecte, elle est claire.
- La phrase nomme le destinataire étranger et le pays : c'est ce qui rend le consentement éclairé sur le transfert. Elle ne
  dit pas « J-7, J-1… » : les décalages viennent du pack (constat EM-06).
- « Mes données » est l'écran réel de l'application mobile (clé `my_data`). Le site n'a pas d'écran de ce nom : sur le web,
  ne jamais nommer « Mes données » ; écrire « dans l'application » ou le nom de l'écran web réel qui gère les consentements
  (WEB-EM-01 vérifie).
- `text_version` envoyé avec la case = la **nouvelle** version de la politique de confidentialité (§3) : c'est la preuve que la
  personne a vu le texte qui mentionne l'e-mail et Postmark.

### 2.2 Clés touchées (relevé, pour information)

- Web : `apps/web/src/lib/i18n-signup.ts` `signup.consent.sms` (fr « J'accepte de recevoir des rappels par SMS. », en « I agree
  to receive reminders by SMS. ») + une clé nouvelle pour la phrase d'information ; même texte dans l'espace éleveur.
- Mobile : `apps/mobile/lib/core/i18n/strings_fr.dart` et `strings_en.dart` `consent_messages_sms` (« Recevoir des SMS ») et
  `consent_messages_sms_desc` (« Rappels J-7, J-1, jour J, J+3. ») → libellé et phrase ci-dessus.

---

## 3. Politique de confidentialité (pour SEC-02 et la publication des textes)

À ajouter dans une **nouvelle version** du texte `confidentialite` servi par `GET /v1/legal/texts` (fr et en). La version
change, donc les nouveaux consentements la référencent ; le texte précédent reste consultable pour les preuves.

### 3.1 fr

**Rappels par SMS et par e-mail.** Si vous l'acceptez (case « Recevoir mes rappels par SMS et e-mail »), nous vous envoyons
les rappels de vaccins et de soins prévus pour vos animaux. Ils partent par e-mail si votre adresse est confirmée ; sinon, ou si
l'e-mail n'arrive pas, par SMS si votre formule le permet. Le message contient le nom de la maladie ou du soin, l'animal ou
le lot concerné et la date prévue. Vous pouvez arrêter à tout moment dans l'application (Mes données) : l'arrêt vaut pour les
SMS et les e-mails, dès l'envoi suivant. Les rappels restent visibles dans l'application.

**Alertes graves.** Quand une règle d'alerte de votre ferme détecte un problème grave (par exemple une mortalité ou une mesure
de capteur anormale), nous vous prévenons dans l'application, et aussi par e-mail et par SMS, parce que c'est le service
d'alerte que vous utilisez. Vous pouvez refuser ces e-mails et SMS d'alerte dans Réglages ; l'alerte reste affichée dans
l'application.

**Prestataires et transfert hors du Cameroun.** Les SMS passent par un opérateur SMS. Les e-mails (connexion, confirmation
d'adresse, rappels, alertes, avis sur votre essai ou votre compte) passent par Postmark, un service d'ActiveCampaign LLC situé
aux États-Unis. Postmark reçoit votre adresse e-mail et le texte du message, uniquement pour l'envoyer ; il agit pour notre
compte, selon un accord de traitement des données. Ce transfert hors du Cameroun a été décidé par RecallFarm avec ces garanties.
Nos e-mails ne contiennent ni votre numéro de téléphone ni votre mot de passe.

**Durées.** Nous gardons la trace des SMS et e-mails de rappel et d'alerte 24 mois, puis nous effaçons le numéro et le texte ;
votre adresse e-mail n'y est pas copiée. La trace des autres e-mails est gardée 90 jours (12 mois pour l'avis qui annonce la
suppression d'un compte gratuit). Postmark garde le contenu des e-mails pendant une durée courte fixée dans notre compte ; si une
adresse est refusée définitivement par sa boîte (rebond), Postmark garde cette adresse dans sa liste de blocage pour ne plus
y écrire. Si vous supprimez votre compte, votre numéro et votre adresse sont retirés de ces traces.

### 3.2 en

**Reminders by SMS and e-mail.** If you agree (box "Get my reminders by SMS and e-mail"), we send you the vaccine and care
reminders planned for your animals. They go by e-mail if your address is confirmed; otherwise, or if the e-mail does not get
through, by SMS if your plan includes it. The message contains the name of the disease or care, the animal or group concerned
and the due date. You can stop at any time in the app (My data): stopping applies to both SMS and e-mail, from the next sending. Reminders
stay visible in the app.

**Serious alerts.** When an alert rule of your farm detects a serious problem (for example deaths or an abnormal sensor
reading), we warn you in the app, and also by e-mail and SMS, because this is the alert service you use. You can refuse these
alert e-mails and SMS in Settings; the alert stays visible in the app.

**Service providers and transfer outside Cameroon.** SMS go through an SMS operator. E-mails (sign-in, address confirmation,
reminders, alerts, notices about your trial or your account) go through Postmark, a service of ActiveCampaign LLC based in the
United States. Postmark receives your e-mail address and the text of the message, only to send it; it acts on our behalf under a
data processing agreement. RecallFarm decided this transfer outside Cameroon with these safeguards. Our e-mails never contain
your phone number or your password.

**Retention.** We keep a record of reminder and alert SMS and e-mails for 24 months, then erase the number and the text; your
e-mail address is not copied into it. The record of other e-mails is kept for 90 days (12 months for the notice announcing the
deletion of a free account). Postmark keeps the content of e-mails for a short period set in our account; if an
address is permanently refused by its mailbox (bounce), Postmark keeps that address in its suppression list so as not to
write to it again. If you delete your
account, your number and address are removed from these records.

Notes pour SEC-02 : le contact du DPO, les droits (accès, rectification, opposition, effacement, portabilité) et les
paragraphes déjà exigés par SEC-01 §12.2 (empreintes 24 mois, sauvegardes 35 jours) restent à leur place ; les paragraphes
ci-dessus s'y ajoutent. « Durée courte fixée dans notre compte » sera remplacée par le chiffre réglé par OPS-EM-01.

**Conditions de publication de ce §3** : (1) purge d'`outbound_emails` à 90 jours et effacement de `recipient_email` et
`body` à la suppression du compte livrés et testés (EM-09), sinon « 90 jours » et « retirés de ces traces » seraient faux ;
(2) Q-SEC-EM-01 tranchée (EM-02), sinon retirer « alertes » et « avis sur votre essai » de la liste des e-mails Postmark et
garder ces e-mails hors production.

---

## 4. Avis motivé : faut-il re-informer les éleveurs qui ont déjà consenti ?

**En droit.** Le consentement doit être spécifique et éclairé. Le consentement `messages_sms` a été recueilli avec le libellé
« J'accepte de recevoir des rappels par SMS » (web) ou « Recevoir des SMS » (mobile) et une politique qui ne parlait ni
d'e-mail, ni de Postmark, ni de transfert aux États-Unis. L'élargissement ajoute un canal, un destinataire et un transfert hors
du pays : ce n'est pas un simple détail d'exécution. Pour ces personnes, une simple information ne suffirait pas : il faudrait
**redemander l'accord** (nouvelle case, nouvelle `text_version`) avant le premier e-mail de rappel ; à défaut de réponse, leur
consentement continuerait à couvrir le SMS seul.

**En fait.** Décompte DI-EM-02 (Q-D14-04, lecture seule en production, 2026-12-08) : **aucun** consentement `messages_sms`
accordé (3 lignes de consentement en tout, toutes à refusé) ; la base de production est la recette à données fictives (D-01).
Personne n'a donc consenti sous l'ancien texte. **Avis : pas de re-information ni de re-demande à organiser.** Construire un
mécanisme de re-demande pour zéro personne serait du code sans usage.

**Condition** (constat EM-03, moyen) : entre aujourd'hui et la mise en service, l'ancien libellé reste en ligne (web,
applications mobiles déjà installées, consentements saisis hors ligne et synchronisés plus tard). Donc :
1. publier la nouvelle version de la politique (§3) et les nouveaux libellés (§2) **avant ou avec** la mise en service des
   e-mails de rappel ;
2. à la mise en service, exécuter en lecture seule et coller au journal de déploiement :
   ```sql
   -- psql, lecture seule. Regle du « dernier choix » = celle d'access.service.ts (sharedWith) :
   -- ORDER BY created_at DESC, granted ASC, id DESC. Sans filtre ferme ni organisation, sauf si le contrat
   -- (scheduler.consent_filter, demande a l'architecte) en fixe un : alors exactement celui-la.
   \set v 'NOUVELLE_VERSION_CONFIDENTIALITE'
   SELECT count(*) FROM (
     SELECT DISTINCT ON (c.user_id) c.user_id, c.granted, c.revoked_at, c.text_version
       FROM consents c
      WHERE c.scope = 'messages_sms'
      ORDER BY c.user_id, c.created_at DESC, c.granted ASC, c.id DESC
   ) l
   WHERE l.granted AND l.revoked_at IS NULL AND l.text_version <> :'v';
   ```
   (chiffre seulement, aucun identifiant exporté) ;
3. ce décompte est une **porte**, pas une consigne : s'il vaut **0**, le canal e-mail des rappels peut être activé ; s'il est
   **> 0**, **ne pas activer le canal e-mail des rappels** et poser la question au PO (re-demande de l'accord à ces comptes ou
   autre choix) ; rien n'est décidé d'avance.

Mesure de bonne pratique, valable pour tous (constat EM-04, faible) : chaque e-mail de rappel se termine par une ligne de
désinscription simple (« Pour ne plus recevoir ces rappels : Mes données, dans l'application RecallFarm. » / « To stop these
reminders: My data, in the RecallFarm app. »). Elle rend le retrait aussi facile que l'accord, sans lien porteur de jeton.

---

## 5. Base légale des alertes critiques (`alerts.legal_basis`)

### 5.1 Avis

Hypothèse de l'architecte : intérêt légitime (sécurité des animaux, santé publique), même règle pour l'e-mail et le SMS,
consentement aux rappels non exigé, droit d'opposition dans les réglages.

- **Confirmé** : aucun consentement exigé ; **même règle pour l'e-mail et le SMS** (sinon on créerait l'absurdité d'un SMS
  d'alerte autorisé et d'un e-mail interdit, ou l'inverse) ; possibilité de refuser dans les réglages ; le refus coupe les deux
  canaux externes ensemble ; la notification dans l'application reste.
- **Corrigé (fondement)** :
  1. **Exécution du contrat** en premier. L'alerte grave est le service lui-même : l'éleveur a créé sa ferme, ses registres
     ou ses capteurs, et les règles d'alerte viennent du pack qu'il utilise ; le message porte sur ses propres animaux.
     Ce fondement est reconnu par toutes les lectures de la loi 2024/017 et de la convention de Malabo.
  2. **Intérêt légitime (sécurité des animaux)** en second seulement : la reconnaissance de l'intérêt légitime comme fondement
     autonome dans la loi 2024/017 est **à confirmer par le juriste** (la convention de Malabo ne le cite pas) ; le registre
     l'utilise déjà (T-02, T-07, T-08) : même réserve.
  3. **« Santé publique » retiré** : c'est une mission des services vétérinaires de l'État, pas un fondement dont RecallFarm
     peut se prévaloir pour écrire à un éleveur. L'« intérêt vital » ne s'applique pas non plus (il vise des personnes).
- **Opposition** : sous le fondement contractuel, la loi n'impose pas un droit d'opposition ; je le **maintiens quand même**
  comme exigence (constat EM-05) : il rend le fondement subsidiaire (intérêt légitime) solide, il coûte peu, et l'e-mail d'alerte
  est un transfert vers les États-Unis que l'éleveur doit pouvoir refuser.
- Le transfert des e-mails d'alerte vers Postmark : D-14 point 5 vise « connexion ET rappel » ; Q-D14-01 a décidé les e-mails
  d'alerte le même jour. À faire confirmer par écrit par le PO que le feu vert couvre aussi les alertes et les avis d'essai
  (BB-04) (constat EM-02, faible ; question Q-SEC-EM-01).

Le texte de `alerts.legal_basis` du contrat est donc à remplacer (architecte) par : « Exécution du contrat (service d'alerte
choisi par l'éleveur), à défaut intérêt légitime (sécurité des animaux) ; e-mail et SMS sous la même règle ; consentement aux
rappels non exigé ; opposition dans Réglages, qui coupe l'e-mail ET le SMS d'alerte ; push conservé. »

### 5.2 Portée de l'opposition

- Vise les messages adressés **au compte qui s'oppose** : e-mail et SMS de niveau 1 (propriétaire).
- Niveau 2 (astreinte) : si `oncall_default.phone` est vide, `alerts.service.ts` retombe aujourd'hui sur le téléphone du
  propriétaire ; ce repli doit **respecter l'opposition** du propriétaire (pas de SMS). Un numéro d'astreinte distinct reste
  servi : c'est un choix explicite de l'éleveur pour un tiers.
- Les alertes non critiques (push seul) ne changent pas.
- Lue **à chaque envoi** (comme `consent_filter`) : un retrait d'opposition ou une opposition prend effet à la passe suivante.

### 5.3 Ce qu'il faut stocker

Une **préférence datée et historisée**, distincte des consentements (ce n'est pas un consentement : mélanger les deux dans la
table `consents` inverserait le sens de « absent » — absent = refusé pour un consentement, absent = pas d'opposition ici — et
rendrait l'export et le registre trompeurs).

| Champ | Contenu |
|---|---|
| `id` | UUID v4 créé par le client (hors ligne d'abord) |
| `user_id` | compte qui s'oppose (jamais une ferme : la préférence suit la personne) |
| `code` | `alertes_graves_externes` (un seul code ; jamais un code par canal : même règle e-mail et SMS) |
| `value` | `actif` ou `oppose` |
| `changed_at` | horodatage UTC |
| `source` | `app`, `web` ou `support` (si `support` : identifiant de l'opérateur au journal d'audit T-09) |
| `text_version` | version de la politique affichée au moment du choix |
| champs de synchro | comme toute entité (CLAUDE.md) : le réglage marche hors ligne |

Règles : ajout seul ; état courant = dernière ligne du compte ; **aucune ligne = `actif`** ; lecture indexée par `user_id` à
chaque envoi ; exportée avec les données du compte (portabilité) ; effacée avec le compte (EF-CON-04) ; aucune donnée de
l'alerte dedans. Écran : Réglages (mobile et web) « Recevoir les alertes graves par SMS et e-mail » (en « Get serious alerts
by SMS and e-mail »), interrupteur activé par défaut, phrase : « Si vous désactivez, l'alerte reste affichée dans
l'application. » / « If you turn this off, the alert stays visible in the app. »
Cela correspond à la tâche « à ajouter » de la fin du lot (stockage + écran + lecture par IOT-EM-01), prérequis d'IOT-EM-01
en production. La forme exacte (table dédiée ou extension d'une table de réglages) est un choix de donnees-interop et de
l'architecte ; les champs ci-dessus sont le minimum.

---

## 6. STRIDE des flux nouveaux et constats

### 6.1 Flux

| # | Flux | Données |
|---|---|---|
| E1 | Ordonnanceur → Postmark (flux « rappels ») : e-mail de rappel | adresse vérifiée, objet, texte (maladie, animal ou lot, date, code de confirmation) |
| E2 | Postmark → webhook de livraison → `outbound_messages.status` | `provider_ref`, statut, adresse (dans le rapport Postmark) |
| E3 | Alertes → Postmark : e-mail d'alerte critique | adresse, texte de l'alerte |
| E4 | Lecture du consentement `messages_sms` et de l'opposition à chaque envoi | état juridique du compte |

### 6.2 Menaces principales

| Réf. | STRIDE | Menace | Parade (porteur) |
|---|---|---|---|
| EM-T1 | Divulgation | Rappel envoyé à une adresse qui n'est pas celle du titulaire (adresse saisie par erreur ou par un tiers) | `contact.usable_email` exige `email_verified_at` (D-14 point 2) ; adresse remise à zéro de preuve à tout changement (déclencheur `users_email_proof_reset`) ; destinataire = propriétaire seulement (IN-EM-02) |
| EM-T2 | Divulgation | Envoi sans consentement ou après retrait | `consent_filter` lu à chaque envoi sur TOUS les canaux externes (IN-EM-02, e2e « retrait → effet à la passe suivante ») |
| EM-T3 | Usurpation | Faux webhook Postmark qui marque `rebondi` pour déclencher des SMS ou couper les e-mails | Authentification du webhook du connecteur (secret, IN-EM-01) ; un faux rebond ne provoque au pire qu'un SMS déjà permis : impact faible |
| EM-T4 | Divulgation | Lien porteur de jeton dans l'e-mail de rappel | Gabarit sans lien à jeton ; code de confirmation court déjà utilisé par SMS ; rien de secret dans `body` |
| EM-T5 | Déni | L'éleveur conteste avoir consenti | `consents` avec `text_version` (nouvelle version, §2) et `channel` ; opposition historisée (§5.3) |
| EM-T6 | Divulgation | Réputation du domaine (rebonds de rappels) qui dégrade les liens de connexion | Flux Postmark séparé (IN-EM-01) ; arrêt d'écrire à une adresse en rebond 30 j ; alerte > 5 % (OPS-EM-01) |
| EM-T7 | Divulgation | Transfert hors du pays sans garanties documentées | §1 et EM-01 |

### 6.3 Constats classés

| ID | Gravité | Constat | Traitement | Porteur | Bloque |
|---|---|---|---|---|---|
| EM-01 | Moyen | Transfert vers Postmark (États-Unis) : le feu vert écrit du PO lève D-11 point 14 et clôt C02 sur le plan de la décision, mais ni l'accord de traitement Postmark (DPA) archivé ni la référence de la démarche auprès de l'autorité (que le PO a dit mener lui-même) ne sont au dossier | Archiver le DPA accepté (copie datée hors dépôt, référence dans le registre) et la référence de la démarche ; confirmer la procédure avec le juriste | PO, DPO | **Pilote avec de vrais éleveurs** (pas l'intégration, pas la recette à données fictives) |
| EM-02 | Faible | D-14 point 5 nomme « connexion et rappel » ; les e-mails d'alerte (Q-D14-01) et les avis d'essai (BB-04) passent aussi par Postmark | Confirmation écrite du PO (Q-SEC-EM-01) | PO | **Publication du §3 tel quel**, ou e-mails d'alerte et d'essai en production, tant que Q-SEC-EM-01 n'est pas tranchée |
| EM-03 | Moyen | Consentements `messages_sms` recueillis sous l'ancien libellé d'ici la mise en service (web, mobiles installés, saisie hors ligne) | Textes publiés avant ou avec la mise en service ; décompte de §4 collé au journal de déploiement ; si > 0, canal e-mail des rappels non activé, question au PO | BE-EM-03, WEB-EM-01, ME-EM-01, devops-sre | **Mise en service des e-mails de rappel** |
| EM-04 | Faible | E-mail de rappel sans ligne de désinscription | Ajouter la ligne du §4 aux gabarits `rappel_email` fr et en de `pays.CM` 1.5.0 | architecte (spécification), moteurs-parametrage (MP-EM-02) | Non |
| EM-05 | Moyen | Opposition aux alertes graves non stockée ; repli du niveau 2 sur le téléphone du propriétaire qui ignorerait l'opposition | §5.2 et §5.3 ; tâche « à ajouter » du lot | architecte, donnees-interop, iot-edge, web, mobile | **E-mails d'alerte en production** (IOT-EM-01) |
| EM-06 | Faible | Mobile `consent_messages_sms_desc` écrit « J-7, J-1, jour J, J+3 » alors que les décalages viennent du pack | Remplacer par la phrase du §2 | ME-EM-01 | Non |
| EM-07 | Moyen | `consent_filter` retire WhatsApp quand `messages_sms` manque, mais n'exige pas `messages_whatsapp` pour un rappel WhatsApp (WhatsApp / Meta : autre destinataire, autre transfert) | La spécification et IN-EM-02 exigent AUSSI `messages_whatsapp` accordé pour le canal `whatsapp` | architecte, integrations | Activation d'un fournisseur WhatsApp réel (aucun aujourd'hui) |
| EM-09 | Moyen | `outbound_emails` : ni purge à 90 jours ni effacement à la suppression du compte (`recipient_email`, `body` gardés ; `retention.service.ts` n'anonymise que `outbound_messages`) alors que T-03 et la politique les promettent | Purge sur `queued_at` (90 jours ; avis de préavis 12 mois) et effacement dans `executeDeletion`, avec tests (reprend SEC-01-R4 et SEC-01-R7) | donnees-interop, backend-elevage | **Publication de T-03 et du §3** |
| EM-08 | Faible | T-01 ne dit rien d'`outbound_emails` (90 jours, avis de préavis 12 mois) ; aucune ligne de registre pour les alertes | Phrase T-01 et T-13 du §1 | BE-EM-03 | Non |

Aucun constat critique ou élevé. Rien dans ce lot ne touche aux dépendances (`npm audit` sans objet pour SEC-EM-01 : aucun
code ni paquet modifié par cette tâche) ; aucun secret dans ce document.

### 6.4 Tests attendus des autres tâches (relecture)

- IN-EM-02 : e2e « sans consentement → ni e-mail ni SMS », « retrait → effet à la passe suivante », « adresse non vérifiée → pas
  d'e-mail » (déjà dans la ligne du lot) ; ajouter « canal whatsapp sans `messages_whatsapp` → non envoyé » (EM-07).
- IOT-EM-01 : e2e « opposition → ni e-mail ni SMS d'alerte, push envoyé » ; « opposition + astreinte vide → aucun SMS au
  propriétaire au niveau 2 » ; « astreinte renseignée → SMS à l'astreinte malgré l'opposition » (EM-05).
- BE-EM-03 : spec du registre (T-03 contient `Postmark`, `Etats-Unis`, `24 mois`, `90 jours` ; T-13 présent).
- MP-EM-02 (studio, `pack-validation.ts`) : un gabarit de canal `email` qui utilise une variable hors de `{{disease}}`,
  `{{subject}}`, `{{when}}`, `{{code}}` (en particulier `{{phone}}`) est refusé ; spec de refus. C'est la preuve de la phrase
  « Nos e-mails ne contiennent ni votre numéro de téléphone ni votre mot de passe » du §3 (aujourd'hui aucun gabarit du dépôt
  n'utilise `{{phone}}`).
- donnees-interop, backend-elevage (EM-09) : spec de purge (ligne à J+91 supprimée, avis de préavis gardé à J+91 puis supprimé
  après 12 mois) et e2e de suppression de compte (`recipient_email` et `body` effacés).
