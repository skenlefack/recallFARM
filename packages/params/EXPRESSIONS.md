# Langage d'expressions RecallFarm — sous-ensemble CEL (MVP)

Référence : dossier `12` §5 (décision D-02 : CEL). Ce document est le **contrat commun** aux deux
implémentations : `apps/api/src/params/expr` (TypeScript), `apps/mobile/lib/core/params/expr` (Dart) et `apps/web/src/lib/expr.ts` (TypeScript, aperçu du studio et formulaires ; ses dates viennent de `exprDates.ts`, copie de `dates.ts` de l'API gardée identique par un test de parité).
Les deux doivent passer **tous** les cas de `vectors/expressions.json` (RG-PAR-02).

## Grammaire (précédence croissante)

```
expr      := ternary
ternary   := or ( '?' expr ':' expr )?
or        := and ( '||' and )*
and       := equality ( '&&' equality )*
equality  := relation ( ('==' | '!=') relation )*
relation  := additive ( ('<' | '<=' | '>' | '>=' | 'in') additive )*
additive  := mult ( ('+' | '-') mult )*
mult      := unary ( ('*' | '/' | '%') unary )*
unary     := ('!' | '-') unary | postfix
postfix   := primary ( '.' IDENT | '[' expr ']' | '(' args? ')' )*
primary   := NUMBER | STRING | 'true' | 'false' | 'null' | IDENT | '(' expr ')' | '[' args? ']'
args      := expr ( ',' expr )*
```

- Appel : seul un **identifiant nu** est appelable (`size(x)`). Tout autre appelant (`a.b()`, `l[0](1)`, `subject.s.size()`)
  est une erreur `syntax` à l'analyse, dans les trois moteurs (vecteurs `expressions.json`, revue v8-workflows M3).
  Contre-signé par l'architecte le 2026-12-01 (CHANGELOG des vecteurs).

- Nombres : entiers ou décimaux (`12`, `0.5`). **Tous les nombres sont des flottants 64 bits** ;
  `7 / 2 == 3.5` (écart volontaire à CEL, plus intuitif pour les référents).
- Chaînes : guillemets simples ou doubles, échappements `\\`, `\'`, `\"`, `\n`.
- `in` : appartenance à une liste (`'rage' in diseases`) ou clé d'un objet.
- `+` concatène deux chaînes ; mélange chaîne/nombre → erreur.
- Accès à un champ absent → `null`. Arithmétique ou comparaison d'ordre avec `null` → erreur `null_operand`.
- `==` / `!=` : égalité profonde (nombres, chaînes, booléens, null, listes).
- `&&`, `||` : court-circuit ; opérandes non booléens → erreur `type`.
- Ternaire : la condition doit être booléenne.

## Fonctions (MVP)

| Fonction | Sens |
|---|---|
| `size(x)` | longueur d'une chaîne ou d'une liste |
| `has(x)` | `x != null` (forme fonction uniquement) |
| `coalesce(a, b, …)` | premier argument non nul |
| `if(c, a, b)` | comme le ternaire |
| `round(x)` / `round(x, n)` | arrondi « demi vers le haut en valeur absolue » à n décimales |
| `abs(x)`, `min(a, b, …)`, `max(a, b, …)` | usuels ; `min`/`max` acceptent aussi une liste unique |
| `sum(list)`, `avg(list)`, `count(list)` | agrégats sur une liste de nombres (`avg([])` → `null`) |
| `days_between(d1, d2)` | nombre de jours entiers de `d1` à `d2` (dates de la grammaire ci-dessous) |
| `add_days(d, n)` | date `YYYY-MM-DD` décalée de n jours |
| `age_days(d)` | `days_between(d, now)` ; `now` est une variable de contexte `YYYY-MM-DD` (ou horodatage de la grammaire ci-dessous) |

Dates (vecteurs `expressions.json`, Q-EXPR-01 ; grammaire stricte, accord architecte 2026-11-30) :
- Grammaire **unique** des arguments date (et de `now`), lue à l'identique par les trois moteurs
  (`apps/api/src/params/expr/dates.ts`, `apps/mobile/lib/core/params/expr/dates.dart`, `apps/web/src/lib/exprDates.ts` (copie de la première), lecteurs écrits à la main,
  jamais `Date.parse` ni `DateTime.tryParse`) ; **rien d'autre** n'est une date :
  - `YYYY-MM-DD` ;
  - `YYYY-MM-DDTHH:MM[:SS[.f]](Z|+HH:MM|-HH:MM)`, `f` de 1 à 6 chiffres.

  Chiffres ASCII seulement, `T` et `Z` majuscules, aucun espace. Contrôle calendaire réel : année 0000 à 9999
  (calendrier grégorien proleptique), mois 01-12, jour existant dans le mois (années bissextiles : `2024-02-29`
  valide, `2025-02-29` et `1900-02-29` refusés), heure 00-23, minutes et secondes 00-59 (pas de seconde
  intercalaire), décalage : heures 00-23, minutes 00-59. Tout autre texte (`'2026-01-11T10:00'` sans décalage, `'1'`,
  `'20260111'`, `'2026-01-11 10:00Z'`, `'2026-02-30'`, `'2026-01-11T24:00Z'`, fraction de 7 chiffres, `'+0100'`)
  donne `type`, sauf dans `now` (voir `age_days` ci-dessous). Une date impossible n'est **jamais** reportée sur le mois
  suivant.
- `YYYY-MM-DD` vaut minuit UTC de ce jour ; un horodatage vaut son instant (heure moins décalage).
- `days_between` compte les jours entiers entre les deux **instants**, tronqués vers zéro : 22 h = 0 jour, dans les
  deux sens (jamais `-0`).
- `add_days` décale le jour **écrit** dans les 10 premiers caractères de `d` (`'2026-01-11T23:00-05:00'` + 1 =
  `'2026-01-12'`), pas le jour UTC de l'instant. Un résultat hors de 0000-01-01..9999-12-31 (ou `n` infini) → `type`.
- `age_days` : `now` absent, non texte, ou dont les 10 premiers caractères ne sont pas une date `YYYY-MM-DD` existante
  (`'20260111'`, `'2026-02-30'`, `'1'`) → `null_operand` (« contexte non fourni ») ; `now` qui commence par une date
  mais sort de la grammaire au-delà (`'2026-01-11xx'`, `'2026-01-11T10:00'`, `'2026-01-11 10:00Z'`) → `type`, comme
  tout argument date illisible. Une fonction de date ne rend **jamais** `NaN` : c'est une valeur ou un code.
- Les appelants passent des dates `YYYY-MM-DD` (date métier dans le fuseau du pays) ou des instants UTC avec `Z`
  (`toUtc().toIso8601String()`, `toISOString()`). Un horodatage **sans** décalage n'est plus lu dans le fuseau de
  l'hôte : il donne `type` des deux côtés.

## Budget
- **Longueur du source** : 1 000 unités de code UTF-16 au plus (`String.length` en TypeScript, Dart et JavaScript :
  même compte ; un caractère accentué compte 1, un emoji hors du plan de base compte 2). Contrôlée **avant toute
  analyse** par les trois moteurs (API, mobile, web) : au-delà → erreur `budget`, même si le source est mal formé ou
  appelle une fonction inconnue. Le studio la signale à la saisie. Raison : le budget d'opérations ne borne pas le
  temps d'analyse (20 000 caractères = 13 à 14 ms sur poste de développement ; 1 000 caractères tiennent dans les
  10 ms du dossier 12 §5 sur un téléphone d'entrée de gamme). Q-PAR-WF-03 (architecte, 2026-12-01).
- **Opérations** : 10 000 par évaluation (chaque nœud évalué compte 1). Dépassement → erreur `budget`. Avec la limite
  de longueur, aucun source accepté n'atteint ce budget ; il reste la seconde garantie (vérifiée sur un arbre construit).
- **Pile** : une pile épuisée pendant l'analyse ou l'évaluation (appel depuis une pile déjà profonde) → erreur `budget`,
  jamais une exception, dans les trois moteurs ; un tel échec n'est pas mis en cache.

## Résultat
`{ "ok": true, "value": … }` ou `{ "ok": false, "error": "<code>" }` avec code parmi
`syntax`, `unknown_function`, `type`, `null_operand`, `division_by_zero`, `budget`, `arity`.
Les vecteurs ne vérifient que le **code** d'erreur.
