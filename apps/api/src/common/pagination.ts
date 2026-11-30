import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Errors } from './errors';

export class PageQuery {
  @ApiPropertyOptional({ type: 'integer', default: 50, minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque cursor returned as next_cursor' })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export function decodeCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    // A forged offset (1e300, Infinity, 1.5, -1) is a 422, never a 500 of the database (revue contrats v6 M2).
    if (Number.isSafeInteger(o?.o) && o.o >= 0) return o.o;
  } catch {
    /* unreadable cursor: refused below */
  }
  throw Errors.validation({ cursor: 'curseur invalide' });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Keyset cursor (timestamp with microseconds, id) of a list ordered by (created_at DESC, id DESC). */
export function encodeKeyset(at: string, id: string): string {
  return Buffer.from(JSON.stringify({ k: at, i: id })).toString('base64url');
}

export function decodeKeyset(cursor: string): { at: string; id: string } {
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    // Well formed AND a real instant (contre-revue n3): the round trip through toISOString refuses 30 February, and the year
    // must be at least 1 (PostgreSQL has no year 0).
    const ms = typeof o?.k === 'string' && PG_TIMESTAMP.test(o.k) ? Date.parse(o.k) : NaN;
    const real = !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 23) === o.k.slice(0, 23) && Number(o.k.slice(0, 4)) >= 1;
    if (real && typeof o.i === 'string' && UUID.test(o.i)) return { at: o.k, id: o.i };
  } catch {
    /* unreadable cursor: refused below */
  }
  throw Errors.validation({ cursor: 'curseur invalide' });
}

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

/** Offset pagination helper: fetches limit+1 rows through `fetch(offset, limit+1)`. */
export async function paginate<T, R = T>(
  q: { limit?: number; cursor?: string },
  fetch: (offset: number, take: number) => Promise<T[]>,
  map: (row: T) => R | Promise<R> = (r) => r as unknown as R,
): Promise<Page<R>> {
  const limit = Math.min(q.limit ?? 50, 500);
  const offset = decodeCursor(q.cursor);
  const rows = await fetch(offset, limit + 1);
  const more = rows.length > limit;
  const data = await Promise.all(rows.slice(0, limit).map(map));
  return { data, next_cursor: more ? encodeCursor(offset + limit) : null };
}

/**
 * Money of a stored row: the currency is the row's own, never a default. An amount stored without
 * its currency breaks the writes' invariant (DTOs require one): it is reported, not guessed.
 */
export function money(amountMinor: number | null | undefined, currency: string | null | undefined) {
  if (amountMinor === null || amountMinor === undefined) return null;
  if (!currency) throw new Error('montant enregistre sans devise : donnee incoherente');
  return { amount_minor: Number(amountMinor), currency };
}
