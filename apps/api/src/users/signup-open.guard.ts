import { CanActivate, Injectable } from '@nestjs/common';
import { Errors } from '../common/errors';
import { SignupService } from './signup.service';

/**
 * POST /v1/auth/register : inscription fermee (Q-WEB-MDP-12) -> 422 BUSINESS_RULE SIGNUP-CLOSED, MEME reponse quel que soit le corps (meme invalide).
 * Une garde passe AVANT les pipes de validation, tout compteur et tout hachage : aucune enumeration, aucun budget consomme.
 */
@Injectable()
export class SignupOpenGuard implements CanActivate {
  constructor(private readonly signup: SignupService) {}

  canActivate(): boolean {
    if (!this.signup.isOpen()) throw Errors.business('SIGNUP-CLOSED', "L'inscription ouvre bientôt.");
    return true;
  }
}
