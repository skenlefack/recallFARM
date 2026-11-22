# Revue independante — int/phase1-vague3, perimetre d14a2d6..c188576 (vague 4 : Q-SYNC-01, devise/pays, mobile, tests)

- Worktree : C:\dev\rf-v3 (branche int/phase1-vague3), lecture seule. 14 commits, 40 fichiers, +596/-198.
- Relecteur : agent `relecteur` (2026-11-22).
- Contrainte : pas d'e2e (une suite tourne deja sur la machine) ; tests unitaires cibles et lecture du code.

## Execute

| Commande (apps/api) | Resultat |
|---|---|
| `npx jest src/common/pagination.spec.ts src/notifications/ussd-session.service.spec.ts` | 2 suites, 11 tests verts |
| `npx tsc --noEmit -p tsconfig.json` | 0 erreur |
| `npx tsc --noEmit -p tsconfig.test.json` (e2e compris) | 0 erreur |
| `npx eslint` sur tx-context.ts, sync.service.ts, pagination.ts, farms.service.ts | 0 erreur |
| Verification TypeORM 0.3.26 (node_modules) | `EntityManager.transaction` reutilise le queryRunner du manager ; `PostgresQueryRunner.startTransaction` pose `SAVEPOINT typeorm_<n>` quand transactionDepth > 0 |

Non execute : e2e (sync, recette-mvp, payment-open-migration), `flutter analyze` / `flutter test`, bench. Les points B1 et M1 viennent de la lecture du code ; ils n'ont pas ete reproduits par une sonde.

## Verifie et tient

- **Portee du contexte (pas de fuite)** : `TxContext.run` n'est appele qu'a un seul endroit (sync.service.ts:346-351), a l'interieur du rappel de `ds.transaction`. Le `catch` de `one()` (branche 23505) s'execute hors du `als.run`, donc `this.row()` et `settle()` y lisent bien la base validee, hors de la transaction annulee. Les `@Cron` (alerts.service.ts:373) et les planificateurs sont armes hors de tout store, donc `dbOf` y renvoie `ds.manager`. Aucun setTimeout/setInterval/EventEmitter n'est cree dans le chemin du push (le seul setTimeout de sync, dans releaseLease, est hors transaction). Les continuations `await` reprennent dans le contexte de l'appelant, donc les rappels internes du pool pg ne melangent pas les contextes de deux requetes HTTP concurrentes.
- **Transactions imbriquees** : health-events.service.ts:164 `this.db.transaction(...)` devient un SAVEPOINT dans un push et reste une transaction autonome en REST. `recount(batchId, m = this.db)` et `opts.manager ?? this.db` : le parametre par defaut est evalue a chaque appel, donc c'est bien le manager courant. Les autres `ds.transaction` (billing, studio, imports, params.ensureSourcePacks, retention) ne sont pas appeles depuis le push.
- **Ecritures du push** : dans les services convertis (farms, livestock, journal, health-events, reminders, subjects, tasks, stock-sales, alerts, access), plus aucun `this.ds.` en dehors du getter. Les `this.ds` restants dans sync.service.ts sont voulus : bail (acquire/hold/releaseLease), loadReceipts (avant la transaction) et pull.
- **Bail et recu** : le bail est prolonge hors transaction, avant le changement. `writeReceipt` le reverifie dans la transaction (FOR SHARE, verrou tenu jusqu'au COMMIT, apres la derniere ecriture). Un bail perdu au moment du recu leve SYNC-BUSY, ce qui annule ecriture et recu. Un rejet metier annule aussi les ecritures partielles (aucun service du chemin n'ecrit un journal avant de lever une erreur ; le seul cas, param_override_events de farms.settings, n'est pas dans le push).
- **23505** : un INSERT concurrent sur la meme PK attend la fin de l'autre transaction. Si elle est validee, on obtient 23505 et l'acquittement se fait hors transaction (`settle`) ; si elle est annulee, notre INSERT passe. Les autres contraintes uniques donnent CONFLICT, comme avant. Le test B-B1 simule l'autre push hors transaction, ce qui est correct.
- **Delais** : un echec de connexion au pool (« timeout exceeded when trying to connect ») est une erreur d'infrastructure (503) et n'entre pas dans le compteur SYNC-STUCK (isTimeoutError = 57014/55P03 seulement).
- **Devise** : `money()` ne complete plus avec XAF. Toutes les ecritures applicatives renseignent la devise avec le montant (health-events.service.ts:148-149, stock-sales.service.ts:145-146, :242, :285) ; farms.currency, products_sales.currency et expenses.currency sont NOT NULL. Les colonnes nullables sont health_events.currency, stock_movements.currency, subscriptions.currency et outbound_messages.currency ; les deux dernieres ne passent pas par money(). Sur des donnees ecrites par l'application, un GET ne peut donc pas repondre 500 (voir m1 pour les donnees ecrites autrement). `normaliseMoney` : la devise vient de la ligne, puis de l'exploitation ; sinon 422 fields.currency. Le mobile envoie toujours la forme objet {amount_minor, currency}, donc le repli n'est utilise que par les clients en forme plate.
- **farms.upsert** : pays sans pack ou pack sans devise -> 422 fields.country (e2e recette « ZZ »).
- **Import** : pays et devise viennent de l'organisation (e2e SN/XOF). assertOrgManager passe avant, donc organisation_id n'est pas nul.
- **Mobile** : Farm.country/currency nullables sans valeur par defaut ; plus de 'XAF'/'FCFA' dans lib/ (hors i18n). E04 : aucun pays preselectionne, validateur « Choisissez un pays. » ; vente et depense bloquees sans devise ; cout d'un acte et d'un mouvement de stock desactives sans devise. i18n fr/en pour les 2 nouvelles cles. Test de contrat du consentement : cles du corps incluses dans ConsentDto.properties, champs requis presents, enums respectes, id UUID v4.
- **Tests** : payment-open-migration ne depend plus de la position de la migration (annule PaymentOpenGuard et les suivantes, puis verifie que le meme ensemble est rejoue). Q-SYNC-01 passe de it.failing a it, avec un espion au niveau du driver (PostgresQueryRunner.prototype.query), le seul niveau qui voit les requetes de la transaction. ussd-session.service.spec : le mock pollRefunds manquant masquait l'appel ; l'assertion toHaveBeenCalledTimes(2) montre maintenant que les remboursements sont interroges apres chaque tick reussi.
- **Typage** : rawBody et les espions (...args: unknown[]) sans any ni @ts-ignore.

## BLOQUANT

### B1 — Le push tient une connexion par changement et en demande une seconde au pool : epuisement du pool, toute l'API figee (N1 en pire)
- **Fichiers** : apps/api/src/sync/sync.service.ts:346-351 (la transaction prend une connexion pour tout le changement). Lectures qui demandent une AUTRE connexion pendant ce temps :
  - apps/api/src/billing/entitlements.service.ts:65 et :79 (forUser, forFarm via this.ds.query), appelees par apps/api/src/health/reminders.service.ts:78 (recompute, a chaque lot, chien, animal et acte sanitaire) et par apps/api/src/farms/farms.service.ts:95 (creation d'exploitation) ;
  - apps/api/src/params/params.service.ts:152 (farmOverrides, premier changement de chaque exploitation dans un push) et :103 (publishedPacks, toutes les 30 s) ;
  - apps/api/src/notifications/messaging.service.ts:37 et :80 (journal des messages d'alerte, voir M1).
  - Pool : apps/api/src/database/data-source.ts:34-35 (max 10, connectionTimeoutMillis 10 s).
- **Probleme** : avant ce lot, chaque requete du push empruntait puis rendait une connexion, et le README l'affirme encore (« No database connection is held while a push runs », apps/api/README.md:148). Maintenant chaque changement garde une connexion du BEGIN au COMMIT et, pour la plupart des entites, en demande une deuxieme au milieu (entitlements.forFarm dans recompute). Avec autant de pushes simultanes (appareils differents) que de connexions, chacun garde la sienne et attend une seconde qui ne se libere pas. C'est exactement le schema de N1 (docs/plan/revues/P1.1-P1.2-integrations.md:129-133), mais cette fois sans condition : pas de Redis qui l'evite, et sur la route la plus sollicitee.
- **Scenario** : pool de 10 (defaut). Une cooperative recupere le reseau le matin et 10 telephones poussent leur file (lots, actes, journaux) en meme temps. Les 10 transactions sont ouvertes, chacune attend une connexion pour `SELECT ... FROM subscriptions`. Au bout de 10 s, 10 erreurs « timeout exceeded when trying to connect » donnent 10 reponses 503. Pendant ces 10 s, toutes les autres routes (webhooks de paiement, USSD, OTP, web) attendent aussi et echouent. Avec Retry-After, les appareils renvoient ensemble et le cycle recommence. Ce n'est pas un blocage permanent (le delai de connexion le borne), mais un effondrement du debit sous charge, qui augmente avec le nombre d'appareils.
- **Correction** :
  - (a) Passer en dbOf(this.ds) les lectures appelees depuis le push : EntitlementsService (forUser, forFarm, forOrganisation), ParamsService.farmOverrides et publishedPacks. Ce sont des lectures, sans effet de bord.
  - (b) Sortir l'envoi des messages de la transaction (voir M1).
  - (c) Filet de securite : un semaphore local qui limite les transactions de push simultanees a max(1, DB_POOL_MAX - 2).
  - (d) Garde de test : en NODE_ENV=test, enrober DataSource.query/createQueryRunner pour lever une erreur quand TxContext.current() est defini et que la requete ne passe pas par ce manager. Cela detecte tout this.ds oublie, maintenant et plus tard.
  - Test : pool max 3, 4 pushes simultanes d'actes sanitaires sur 4 appareils ; tous doivent repondre 200 en moins de DB_CONNECT_TIMEOUT_MS. Le README:148 est a corriger dans le meme commit.

## MAJEUR

### M1 — Effets externes (SMS, journal des messages) dans la transaction du changement : SMS d'alerte en double apres une annulation, verrous tenus pendant un appel HTTP
- **Fichiers** :
  - apps/api/src/journal/journal.service.ts:172-174 (recount verrouille la ligne batches, puis alerts.evaluateDailyLog) ;
  - apps/api/src/alerts/alerts.service.ts:135 et :155-158 (notify appelle messaging.send en canal push puis SMS pour une alerte critique) ;
  - apps/api/src/notifications/messaging.service.ts:69-80 (record sur une autre connexion, validee tout de suite, puis appel HTTP au fournisseur : jusqu'a 15 s, timeout_ms reglable jusqu'a 60 s, plus le jeton OAuth jusqu'a 15 s).
- **Probleme 1 (double envoi)** : la ligne alert_events est maintenant dans la transaction, mais le SMS et la ligne outbound_messages ne le sont pas. Si le changement est annule apres notify, l'alerte disparait alors que le SMS est parti et que la ligne outbound_messages (sans FK) pointe vers une alerte qui n'existe pas. Au renvoi, raise ne trouve plus d'alerte « recente » (rien n'a ete valide), en cree une nouvelle et envoie un second SMS critique, facture. Avant ce lot, l'alerte etait validee et le renvoi tombait dans la branche recent (repeat_count += 1), sans nouvel SMS.
- **Scenario** : c'est precisement le cas Q-SYNC-01. Fusion d'un journal dont la mortalite declenche l'alerte critique, puis 40P01 sur l'audit conflict_merge (ou toute panne avant le COMMIT, ou un bail perdu au recu) : 503, renvoi, deux SMS « ALERTE CRITIQUE » au meme eleveur, deux lignes outbound_messages, une seule alerte. Le test Q-SYNC-01 ne s'en apercoit pas, car il n'a ni regle d'alerte declenchee ni verification sur outbound_messages.
- **Probleme 2 (verrous)** : pendant l'appel HTTP au fournisseur SMS, la transaction garde le verrou de ligne pose par recount sur batches, ainsi que ses autres ecritures. Un autre appareil qui pousse un journal du meme lot attend sur UPDATE batches. Au-dela de DB_LOCK_TIMEOUT_MS (10 s par defaut), il recoit 55P03, donc un 503 et un increment du compteur SYNC-STUCK. Apres 3 renvois dans la meme situation (alertes repetees un jour d'epidemie, fournisseur lent), un changement valide de cet appareil est rejete (SYNC-STUCK) : perte de donnee hors ligne.
- **Correction** : boite d'envoi transactionnelle.
  - Dans la transaction, notify ecrit seulement la ligne outbound_messages en en_file, via dbOf.
  - L'envoi au fournisseur se fait apres le COMMIT : soit un crochet TxContext.afterCommit(fn) execute par one() apres ds.transaction, soit le planificateur de notifications qui depile en_file.
  - Hors transaction (REST, IoT), le comportement reste immediat.
  - Test e2e : fusion qui declenche l'alerte critique + 40P01 sur conflict_merge, puis renvoi : 1 alerte, 1 SMS envoye au fournisseur simule, 0 ligne outbound_messages orpheline.

## MINEUR

### m1 — money() leve une Error brute : une seule ligne incoherente fait repondre 500 a toute la liste et rend le changement de synchro rejetable
- **Fichier** : apps/api/src/common/pagination.ts:59-62 ; colonnes nullables health_events.currency et stock_movements.currency (InitSchema.ts:236, :301).
- **Scenario** : une ligne health_events avec cost_minor = 1500, currency = NULL, ecrite par SQL manuel, par une reprise de donnees ou par un futur import. GET /farms/:id/health-events repond 500 pour toute la liste, pas seulement pour la ligne. En synchro, health.upsert serialise la ligne apres l'ecriture : l'Error annule le changement et le rejette (code 500 dans rejected), sans indication pour l'eleveur. Via normaliseMoney(base, existing.currency ?? farmCurrency) (sync.service.ts:524), toute modification ulterieure de cette ligne qui ne porte pas de montant est rejetee definitivement (422 currency).
- **Correction** : faire tenir l'invariant par la base, ce qui rend la levee inatteignable. Migration reversible avec CHECK (cost_minor IS NULL OR currency IS NOT NULL) sur health_events, l'equivalent pour unit_cost_minor sur stock_movements, et une requete de controle dans le runbook avant up. Dans normaliseMoney de la base fusionnee, utiliser aussi la devise de l'exploitation (existing.currency ?? farm.currency, a lire meme quand le changement ne porte pas de montant).

### m2 — Documentation contradictoire
- **Fichier** : apps/api/README.md:148 dit encore « No database connection is held while a push runs », ce qui est faux depuis Q-SYNC-01. La section devrait aussi indiquer que les effets externes (SMS) ne sont pas annules (jusqu'a la correction de M1).

### m3 — Le test e2e de devise ne prouve pas la regle qu'il nomme
- **Fichier** : apps/api/test/sync.e2e-spec.ts:902. Il verifie seulement error: { code: 'VALIDATION_ERROR' }. Un rejet pour une autre raison de validation (categorie, date) passerait aussi. Il faut verifier error.fields.currency. Il manque aussi le cas « montant plat sans devise sur une ligne existante, farm_id absent du changement », qui doit prendre la devise via existing.farm_id (sync.service.ts:515).

### m4 — Garanties de Q-SYNC-01 non couvertes par des tests
- Aucun test unitaire de tx-context.ts : isolation de deux run concurrents, dbOf hors contexte = ds.manager, imbrication.
- Aucun test qu'un rejet metier survenu apres une ecriture partielle ne laisse rien (par exemple acte avec consume_stock, puis erreur de validation dans recompute).
- Aucun test qu'une requete REST concurrente d'un push n'utilise pas la transaction du push.
- Le cas B1 (pool) n'est pas teste ; il faudrait le test N+1 decrit en B1.

### m5 — Import : la devise de l'organisation n'est pas controlee par le pack pays, et une organisation supprimee donne 500
- **Fichier** : apps/api/src/imports-exports/imports-exports.controller.ts:122.
- organisations.currency a DEFAULT 'XAF' (InitSchema.ts:79). Une cooperative country = 'SN' creee sans devise explicite produit des exploitations SN en XAF, alors que farms.upsert aurait pris XOF dans le pack. Il faut prendre la devise du pack pays du pays de l'organisation (meme regle que farms.service.ts:104-110), et refuser (422) si elle differe de celle de l'organisation ou si elle manque.
- findOneOrFail sur une organisation supprimee leve EntityNotFoundError, non traite par le filtre d'erreurs : 500. Utiliser findOne + Errors.notFound('Organisation').

### m6 — Mobile E04 : une exploitation peut etre enregistree hors ligne sans devise, puis refusee par le serveur avec toute sa file
- **Fichier** : apps/mobile/lib/features/onboarding/farm_setup_screen.dart:56-57 et :66.
- **Scenario** : pack pays publie sans currency (ou version locale ancienne). E04 enregistre la ferme sans devise ; au push, farms.upsert repond 422 (« aucune devise connue »). Tous les lots, journaux et actes de cette ferme sont ensuite rejetes (403/404 sur farm_id) : perte de la saisie hors ligne.
- **Correction** : bloquer E04 comme le serveur (bouton desactive et message currency_unknown si le pack choisi n'a pas de devise).
- Detail : pays.first (E04) et la boucle « dernier gagnant » de farmCurrencyProvider (home_data.dart:62-64) ne choisissent pas la meme version du pack quand plusieurs sont presentes. Il faut utiliser la meme selection (derniere publiee) aux deux endroits.

### m7 — Mobile : farmCurrencyProvider depend de resolutionProvider meme quand la devise de la ferme est connue
- **Fichier** : apps/mobile/lib/features/home/home_data.dart:58.
- Si la resolution echoue (packs locaux absents ou illisibles), le provider passe en erreur. valueOrNull vaut alors null, et vente, depense, cout d'acte et cout de stock sont bloques alors que farm.currency est connu.
- **Correction** : determiner le code d'abord, puis n'utiliser currencyOf(res, code) que si la resolution a reussi (sinon symbole = code, unite mineure lue du pack ou 0).

## SUGGESTION

- s1 — apps/api/test/sync.e2e-spec.ts:725 TxContext.run(undefined as never, ...) : exposer plutot TxContext.outside(fn), pour eviter le transtypage never et documenter l'intention.
- s2 — apps/api/src/farms/farms.service.ts:104 : une currency envoyee par le client est acceptee sans controle par rapport au pack du pays. Elle devrait etre controlee (422 si elle differe). Un changement de pays garde l'ancienne devise.
- s3 — Hors perimetre, comportement existant a signaler : access.farm(user, undefined) fait findOne({ where: { id: undefined } }), et TypeORM 0.3 ignore une cle undefined, donc renvoie la premiere exploitation de la table. Un changement expenses/sales avec la forme objet de montant et sans farm_id peut ainsi etre ecrit dans une autre exploitation du meme utilisateur (ou rejete en 403 au lieu de 422). Le nouveau code (sync.service.ts:515-516) l'evite pour la devise, pas pour apply. Ajouter un garde « farm_id obligatoire » dans AccessService.farm.
- s4 — Q-SYNC-02 : 2 allers-retours de plus par changement (BEGIN/COMMIT). Si le plafond devient bloquant, les changements applied_now (revision perimee) et les rejets de validation precoces pourraient eviter la transaction.

## Verdict

**Non fusionnable en l'etat.** L'objectif de Q-SYNC-01 est atteint pour les ecritures en base : transaction par changement, recu inclus, aucun this.ds oublie dans les services d'ecriture, contexte sans fuite, savepoints corrects, 23505 traite hors de la transaction annulee. Mais la transaction a deux consequences non traitees :

- **B1** : chaque changement garde une connexion et en demande une seconde (entitlements, params, messaging). Le pool peut s'epuiser, ce qui fige toute l'API sous charge, sans condition de configuration. C'est N1, que la revue precedente jugeait suffisant pour refuser la fusion.
- **M1** : l'envoi des SMS d'alerte reste dans la transaction. Il n'est pas annule (SMS critique en double au renvoi, precisement dans le scenario Q-SYNC-01) et il garde les verrous pendant l'appel HTTP (55P03 puis SYNC-STUCK chez un autre appareil).

La partie devise/pays (API et mobile) est correcte sur le fond ; m1 a m7 peuvent etre suivis comme items de lot. Une fois B1 (a + c + test N+1) et M1 (boite d'envoi apres COMMIT + test) corriges : fusionnable.

## Suite donnee (2026-11-22, orchestrateur)
| Point | Statut | Preuve |
|---|---|---|
| B1, M1, m2-m4 | Confies a l'agent synchro (branche feat/P1-v4-sync-tx) | en cours |
| m1 money() | **Corrige** : contrainte CHECK reversible `MoneyCurrencyCheck1761500000007` (health_events, stock_movements), up refuse et liste les lignes fautives | 588e7fd ; e2e migrations « MoneyCurrencyCheck : up stops on an amount without currency... » |
| m5 import | **Corrige** : devise du pack pays de la cooperative, 422 si elle differe de `organisations.currency` ou manque, 404 organisation absente | 588e7fd ; e2e recette-mvp « P1.5: an import is refused when... » |
| m6, m7 mobile | **Corrige** | 98df6a5 ; currency_test.dart (199/199 sous Linux, goldens stricts) |
