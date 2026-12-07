/** ADR-020 J : jetons de lien (32 octets base64url, haches SHA-256, fragment d'URL), durees et pages du contrat x-link-tokens. */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import * as configModule from '../config';
import { reloadConfig } from '../config';
import { hashLinkToken, LINK_PAGES, LINK_TOKEN_PATTERN, LINK_TTL_S, linkUrl, newLinkToken, publicAppBase } from './link-tokens';

const contract = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/contracts/auth-mot-de-passe.openapi.json'), 'utf8'))['x-link-tokens'] as {
  ttl_s: Record<string, number>;
  pages: Record<string, string>;
};
const ENV = ['PUBLIC_APP_URL', 'NODE_ENV'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const pageOf = (template: string): string => template.replace('{PUBLIC_APP_URL}', '').replace('#t={token}', '');

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  reloadConfig();
});

describe('jetons', () => {
  it('43 caracteres base64url, uniques, hache SHA-256 hexadecimal different du jeton', () => {
    const a = newLinkToken();
    expect(a.token).toMatch(LINK_TOKEN_PATTERN);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).toBe(hashLinkToken(a.token));
    expect(newLinkToken().token).not.toBe(a.token);
  });

  it('durees et pages : celles du contrat', () => {
    expect({ ...LINK_TTL_S }).toEqual(contract.ttl_s);
    expect(LINK_PAGES.password_reset).toBe(pageOf(contract.pages.password_reset));
    expect(LINK_PAGES.email_verify).toBe(pageOf(contract.pages.email_verify));
  });
});

describe('lien (jeton dans le fragment #t=)', () => {
  it('PUBLIC_APP_URL sans barre finale ; jeton apres #t=, jamais en requete', () => {
    process.env.PUBLIC_APP_URL = 'https://app.exemple.test///';
    reloadConfig();
    expect(publicAppBase()).toBe('https://app.exemple.test');
    const url = linkUrl('password_reset', 'T'.repeat(43)) as string;
    expect(url).toBe(`https://app.exemple.test/compte/nouveau-mot-de-passe#t=${'T'.repeat(43)}`);
    expect(new URL(url).search).toBe('');
    expect(linkUrl('email_verify', 'T'.repeat(43))).toContain('/compte/confirmer#t=');
  });

  it('http admis hors production ; une valeur illisible : aucun lien', () => {
    process.env.NODE_ENV = 'test';
    process.env.PUBLIC_APP_URL = 'http://localhost:8080';
    reloadConfig();
    expect(publicAppBase()).toBe('http://localhost:8080');
    process.env.PUBLIC_APP_URL = 'pas une url';
    reloadConfig();
    expect(publicAppBase()).toBeNull();
    expect(linkUrl('password_reset', 'T'.repeat(43))).toBeNull();
  });

  it('en production : https seulement (un lien en clair donnerait le jeton au reseau), sinon aucun lien', () => {
    const real = configModule.config();
    const spy = jest.spyOn(configModule, 'config');
    spy.mockReturnValue({ ...real, production: true, publicAppUrl: 'http://app.exemple.test' });
    expect(publicAppBase()).toBeNull();
    expect(linkUrl('password_reset', 'T'.repeat(43))).toBeNull();
    spy.mockReturnValue({ ...real, production: true, publicAppUrl: 'https://app.exemple.test' });
    expect(publicAppBase()).toBe('https://app.exemple.test');
    spy.mockRestore();
  });
});
