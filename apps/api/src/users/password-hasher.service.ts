import { Injectable } from '@nestjs/common';
import { config } from '../config';
import { HashGate, hashPassword, needsRehash, parseHash, randomSecret, ScryptFn, ScryptParams, scryptAsync, verifyPassword } from './password-hash';

export interface Verdict {
  /** Le mot de passe correspond a un haché RÉEL (jamais au haché factice). */
  ok: boolean;
  /** Le haché stocke n'a pas les parametres courants : à re-hacher (seulement si `ok`). */
  rehash: boolean;
}

/**
 * Hachage des mots de passe pour les routes (ADR-020 H) : parametres courants de la configuration, sémaphore AUTH-L05, haché factice des
 * identifiants inconnus. Un seul calcul scrypt par verification dans TOUS les cas (compte, compte sans mot de passe, inconnu).
 */
@Injectable()
export class PasswordHasher {
  private gate: HashGate | null = null;
  private gateKey = '';
  private dummy: { key: string; hash: Promise<string> } | null = null;

  /** Calcul scrypt (remplacable dans les tests). */
  scrypt: ScryptFn = scryptAsync;

  /** Parametres courants (configuration). */
  params(): ScryptParams {
    const cfg = config();
    return { ln: cfg.authScryptLn, r: 8, p: cfg.authScryptP };
  }

  private theGate(): HashGate {
    const cfg = config();
    const key = `${cfg.authHashConcurrency}:${cfg.authHashQueue}`;
    if (!this.gate || this.gateKey !== key) {
      this.gate = new HashGate(cfg.authHashConcurrency, cfg.authHashQueue);
      this.gateKey = key;
    }
    return this.gate;
  }

  /** Haché factice aux parametres courants, cree une fois (hors file : un calcul au demarrage) puis refait si les parametres changent. */
  private dummyHash(): Promise<string> {
    const p = this.params();
    const key = `${p.ln}:${p.r}:${p.p}`;
    if (!this.dummy || this.dummy.key !== key) this.dummy = { key, hash: hashPassword(randomSecret(), p, this.scrypt) };
    return this.dummy.hash;
  }

  /** À appeler au démarrage : le premier identifiant inconnu ne paie pas la creation du haché factice. */
  async warm(): Promise<void> {
    await this.dummyHash();
  }

  /** Haché d'un nouveau mot de passe (dans la file AUTH-L05). */
  hash(password: string): Promise<string> {
    return this.theGate().run(() => hashPassword(password, this.params(), this.scrypt));
  }

  /**
   * Compare `password` au haché `stored` ; `stored` nul (compte sans mot de passe, compte inconnu) ou illisible : le calcul se fait sur le
   * haché factice (meme duree) et le verdict est toujours « non ».
   */
  async verify(password: string, stored: string | null): Promise<Verdict> {
    const real = stored !== null && parseHash(stored) !== null;
    const target = real ? stored : await this.dummyHash();
    const matches = await this.theGate().run(() => verifyPassword(password, target, this.scrypt));
    const ok = real && matches;
    return { ok, rehash: ok && needsRehash(target, this.params()) };
  }
}
