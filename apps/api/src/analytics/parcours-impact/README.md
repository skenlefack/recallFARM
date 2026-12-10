# Instantanes nocturnes de l'apport et de l'execution des parcours (DI-PARC-02)

Lot P2-parcours, D-17 P-8 et P-10, ADR-023 section 13, SEC-PARC-31 et 32. Tables `parcours_impact_snapshots` et
`parcours_execution_stats` (migration 034, colonne `on_time_contributors` et index de marge en 035).

## Ce que fait la nuit (03:40, verrou Redis `scheduler:parcours-impact`, `SCHEDULER_ENABLED`)

1. **Consentement lu au calcul** : les fermes sont relues a chaque passage (`consentingFarms`, meme regle SQL `sharedWith` que tous les
   acces partages : dernier consentement `partage_organisation` accorde et non retire, membre actif). Jamais de cache.
2. **Par ferme** (`farm-impact.ts`, en memoire, rien n'est stocke par ferme) : pour chaque trimestre fixe (8 derniers) et chaque
   (speculation, parcours) :
   - execution : journal des ajustements rejoue (`applyFarmAdjustments`), occurrences (`generateTasks`) puis `executionReport` du moteur,
     limitees aux echeances du trimestre ;
   - « maintenant » = moyenne des cycles clos dans les 12 mois qui precedent la fin du trimestre (au plus aujourd'hui), sans correction
     saisonniere (Q-PARC-02) ; valeur reelle de chaque indicateur de pack = expression `kpi` du pack evaluee sur le sujet du lot ;
   - « avant » = situation de depart declaree (`farm_baselines.attributes`, champs du formulaire `farm_baseline` du pack avec `kpi` et
     `kpi_factor`) ; « objectif » = cible ou courbe du parcours au dernier jour du cycle ;
   - **marge par sujet** (`marge_par_sujet`, pas un kpi de pack) : (ventes - depenses affectees au lot) / effectif initial, entier en
     unite mineure dans la devise de la ferme (une ligne d'une autre devise est ignoree, jamais convertie), moyenne des cycles clos ;
     « avant » = champ `baseline: "marge_par_sujet"` du formulaire (Money de la meme devise).
3. **Agregats par Structure** (`aggregate.ts`) : arbre speculation > parcours > classe d'observance (`faible` < 50 %, `moyenne`,
   `forte` >= 80 % de taux dans les delais, mediane des taux des fermes).
4. **Masquage** (`masking.ts`) :
   - cellule < 5 fermes distinctes consentantes : `masked = true`, aucune valeur ;
   - chaque valeur a ses propres `contributors` (fermes qui fournissent `now`) : sous 5, la valeur et la cible sont nulles meme si la
     cellule est publiee (F6). `before` demande 5 fermes qui ont declare leur situation de depart ;
   - `on_time_bp` demande `on_time_contributors >= 5` (CHECK en base) ;
   - suppression complementaire : un total publie avec exactement un enfant masque masque aussi le plus petit enfant publie ; un enfant
     d'un parent masque est masque ; point fixe. Une cellule masquee n'est jamais « total moins les freres publies ».
5. **Ecriture** : identifiants deterministes (UUID v5 de la cle), `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE ... IS DISTINCT FROM` :
   une relance ne touche pas une ligne inchangee. Ce que le passage ne produit plus est supprime (un retrait de consentement sort la
   ferme de TOUTES les periodes ; une Structure sans ferme consentante n'a plus aucune ligne).

## Choix a connaitre

- Periodes : trimestres seulement (`YYYY-Qn`, le contrat accepte aussi `S1`/`S2`) : une seule granularite, deux periodes ne se recouvrent
  jamais, donc aucune difference entre S2 et Q3 ne revele Q4.
- Montants : jamais de flottant. `kind: montant` -> `Money` ; montants de devises differentes jamais melanges (devise la plus
  representee, sinon ordre alphabetique) ; mediane paire = moyenne arrondie (loin de zero) des deux valeurs centrales.
- Seuils de classes : constantes de `aggregate.ts` (50 % et 80 %), pas des donnees de pack (Q-PARC-DI02-02).
- Indicateurs de pack : lus par l'evaluateur d'expressions existant (`subject.*`) ; une expression qui exige un journal du jour (`log.*`)
  ne donne pas de valeur de cycle (null, jamais 0).

## Fichiers

`periods.ts` (trimestres), `stats.ts` (entiers), `masking.ts` (k et suppression), `farm-impact.ts` (par ferme), `aggregate.ts`
(cellules), `loader.ts` (SQL, consentement), `parcours-impact.service.ts` (nuit, ecriture), `parcours-impact.scheduler.ts` (cron).
Tests : `*.spec.ts` (unitaires) et `apps/api/test/parcours-impact.e2e-spec.ts` (PostgreSQL 5452 : 4 fermes, 5 dont 1 sans consentement,
retrait, F6, suppression complementaire, relance, migration 035 up/down/up, EXPLAIN).
