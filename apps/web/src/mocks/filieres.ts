/**
 * Serveur simule : filieres, alias et entites lus des packs publies de `versions` (ENGINES.md §4), sans liste en dur.
 * Meme logique que l'API : liste `speculations` explicite, sinon alias implicites (especes des objets, suffixe du code).
 */
import type { PackContent, PackEntity } from '../api/types';
import { packMeta, versions } from './db';

const SNAKE = /^[a-z0-9_]{1,50}$/;
const semver = (v: string) => v.split('.').map(Number);
const cmp = (a: string, b: string) => {
  const x = semver(a);
  const y = semver(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

export interface MockFiliere {
  code: string;
  version: string;
  content: PackContent;
  aliases: string[];
  entities: Record<string, PackEntity>;
}

function implicitAliases(c: PackContent): string[] {
  const species = c.objects.map((o) => o.species).filter((s): s is string => typeof s === 'string' && SNAKE.test(s));
  const suffix = c.pack.replace(/^filiere\./, '');
  return [...new Set([...species, ...(SNAKE.test(suffix) ? [suffix] : [])])];
}

function implicitEntities(c: PackContent): Record<string, PackEntity> {
  const out: Record<string, PackEntity> = {};
  for (const o of c.objects) {
    const type = o.applies_to;
    if (o.kind === 'form' && typeof type === 'string' && ['batch', 'dog', 'animal'].includes(type) && typeof o.species === 'string' && !out[type]) out[type] = { species: o.species };
  }
  return out;
}

/** Plus haute version publiee de chaque pack filiere, triee par code. */
export function mockFilieres(): MockFiliere[] {
  const best = new Map<string, (typeof versions)[number]>();
  for (const v of versions) {
    if (v.status !== 'publie' || v.content.level !== 'filiere') continue;
    const cur = best.get(v.pack);
    if (!cur || cmp(v.version, cur.version) > 0) best.set(v.pack, v);
  }
  return [...best.values()]
    .sort((a, b) => (a.pack < b.pack ? -1 : 1))
    .map((v) => ({
      code: v.pack,
      version: v.version,
      content: v.content,
      aliases: Array.isArray(v.content.speculations) ? v.content.speculations : implicitAliases(v.content),
      entities: v.content.entities ?? implicitEntities(v.content),
    }));
}

/** Alias (normalise) -> filiere. */
export function filiereOfAlias(alias: string | null | undefined): MockFiliere | undefined {
  if (!alias) return undefined;
  const a = alias.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '').replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  return mockFilieres().find((f) => f.aliases.includes(a));
}

/** Premiere maladie a declaration obligatoire des packs publies dont une espece est portee par la filiere. */
export function defaultDisease(f: MockFiliere): string | null {
  const species = new Set(Object.values(f.entities).map((e) => e.species));
  for (const v of versions) {
    if (v.status !== 'publie') continue;
    for (const o of v.content.objects) {
      if (o.kind === 'disease' && o.notifiable === true && Array.isArray(o.species) && (o.species as string[]).some((s) => species.has(s))) return o.code;
    }
  }
  return null;
}

/** Part des exploitations qui adoptent la filiere (0..1), d'apres les metadonnees du catalogue simule. */
export function adoptionShare(f: MockFiliere): number {
  const total = Math.max(...Object.values(packMeta).map((m) => m.adoption_farms ?? 0), 1);
  return (packMeta[f.code]?.adoption_farms ?? total) / total;
}

/** Valeurs acceptees pour une speculation importee : alias des filieres publiees et especes des profils publies. */
export function acceptedSpeculations(): Set<string> {
  const ok = new Set<string>();
  for (const f of mockFilieres()) f.aliases.forEach((a) => ok.add(a));
  for (const v of versions) {
    if (v.status !== 'publie') continue;
    for (const o of v.content.objects) if (o.kind === 'species_profile') ok.add(o.code);
  }
  return ok;
}
