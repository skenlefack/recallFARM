import { describe, expect, it } from 'vitest';
import { safeNext } from './safeNext';

describe('safeNext (M7)', () => {
  it.each(['//evil.com', '/\\evil', '/%5Cevil', '/%2f%2fevil.com', 'javascript:alert(1)', 'https://x', 'http://x/admin', '/admin\\evil', '/admin/\nx', '/admin/%0d%0a', '/login', '/', '/%', ' /admin', '/administrateur', '///admin', '/admin/..%5c..'])(
    'refuse %j',
    (bad) => expect(safeNext(bad)).toBe('/admin'),
  );
  it.each(['/admin', '/admin/studio', '/admin/studio/v/abc/protocoles', '/admin/exploitations?q=a%20b', '/admin/login?x=1#top'])('accepte %j', (ok) => expect(safeNext(ok)).toBe(ok));
  it('absent ou vide : accueil', () => {
    expect(safeNext(null)).toBe('/admin');
    expect(safeNext(undefined)).toBe('/admin');
    expect(safeNext('')).toBe('/admin');
  });
});
