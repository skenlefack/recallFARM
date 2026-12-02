import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check, evaluate, MAX_SOURCE_LENGTH, roundHalfUp, truthy } from './expr';

type Case = { expr: string; context?: Record<string, unknown>; value?: unknown; error?: string };
// vitest runs with cwd = apps/web
const vectorsPath = resolve(process.cwd(), '../../packages/params/vectors/expressions.json');
const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { context: Record<string, unknown>; cases: Case[] };

describe('expression vectors (packages/params/vectors/expressions.json)', () => {
  it('has cases', () => expect(vectors.cases.length).toBeGreaterThan(20));
  for (const c of vectors.cases) {
    it(`${c.expr}  →  ${'error' in c ? 'error ' + c.error : JSON.stringify(c.value)}`, () => {
      const r = evaluate(c.expr, { ...vectors.context, ...(c.context ?? {}) });
      if (c.error !== undefined) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toBe(c.error);
      } else {
        expect(r).toEqual({ ok: true, value: c.value });
      }
    });
  }
});

describe('expr extras', () => {
  it('a former operation budget probe (10 001 items) is now refused by the source length: still `budget`', () => {
    const big = `sum([${Array.from({ length: 10_001 }, () => '1').join(', ')}])`;
    const r = evaluate(big);
    expect(r).toMatchObject({ ok: false, error: 'budget' });
  });
  it('limits the source to 1 000 UTF-16 code units before any analysis; the studio check reports it (Q-PAR-WF-03)', () => {
    expect(MAX_SOURCE_LENGTH).toBe(1000);
    const atLimit = `size([${Array.from({ length: 494 }, () => '1').join(',')}]) >= 0`;
    expect(atLimit.length).toBe(1000);
    expect(check(atLimit)).toEqual({ ok: true });
    expect(evaluate(atLimit)).toEqual({ ok: true, value: true });
    expect(check(`${atLimit} `)).toEqual({ ok: false, error: 'budget', message: 'expression trop longue : 1001 caractères, 1000 au plus' });
    // Broken or unknown sources over the limit are `budget` too: nothing is analysed.
    expect(check('('.repeat(1001))).toMatchObject({ ok: false, error: 'budget' });
    expect(check(`nope(${'1,'.repeat(500)}1)`)).toMatchObject({ ok: false, error: 'budget' });
    // An emoji is 2 code units: 505 code points but 1 001 units.
    expect(check(`'${'\u{1F600}'.repeat(496)}x' != ''`)).toMatchObject({ ok: false, error: 'budget' });
  });
  it('a stack exhausted while parsing is `budget`, never thrown (called with an almost full stack)', () => {
    const nested = '('.repeat(400) + '1' + ')'.repeat(400);
    const atStackLimit = (): ReturnType<typeof evaluate> => {
      try {
        return atStackLimit();
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        return evaluate(nested);
      }
    };
    expect(atStackLimit()).toMatchObject({ ok: false, error: 'budget' });
    expect(evaluate(nested)).toEqual({ ok: true, value: 1 });
  });
  it('rounds half away from zero', () => {
    expect(roundHalfUp(0.125, 2)).toBe(0.13);
    expect(roundHalfUp(-0.125, 2)).toBe(-0.13);
  });
  it('checks syntax without evaluating', () => {
    expect(check('animal.sexe == "M"').ok).toBe(true);
    expect(check('animal.sexe ==').ok).toBe(false);
    expect(check('nope(1)')).toMatchObject({ ok: false, error: 'unknown_function' });
  });
  it('truthy falls back on errors and non-booleans', () => {
    expect(truthy("subject.production_type == 'ponte'", { subject: { production_type: 'ponte' } })).toBe(true);
    expect(truthy('log.x + 1 > 0', { log: {} }, true)).toBe(true);
    expect(truthy(undefined, {}, true)).toBe(true);
  });
});

describe('expr : alignement sur le moteur API (RG-PAR-02)', () => {
  it('ne rend jamais -0', () => {
    expect(evaluate('-0')).toEqual({ ok: true, value: 0 });
    expect(Object.is((evaluate('round(-0.4)') as { value: number }).value, 0)).toBe(true);
  });
  it('indexe par entier, hors limites = null', () => {
    expect(evaluate('[1,2][5]')).toEqual({ ok: true, value: null });
    expect(evaluate('[1,2][0.5]')).toMatchObject({ ok: false, error: 'type' });
  });
  it('round refuse des decimales invalides', () => {
    expect(evaluate('round(1.5, 16)')).toMatchObject({ ok: false, error: 'type' });
  });
  it('ignore les proprietes heritees', () => {
    expect(evaluate('constructor', {})).toEqual({ ok: true, value: null });
  });
});
