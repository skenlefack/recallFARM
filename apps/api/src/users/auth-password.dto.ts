import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { LINK_TOKEN_PATTERN } from './link-tokens';
import { PASSWORD_MAX, PASSWORD_MIN } from './password-policy';

/**
 * Raw size guard of every password field, the same everywhere (login, reset, change): 4096 characters. The length rule of the policy
 * (128 code points AFTER NFKC) is judged by the policy alone, so that a verbose Unicode form is not refused before it is normalised.
 */
export const RAW_PASSWORD_GUARD = 4096;

/** Numero E.164 OU adresse e-mail (contrat `IdentifierString`). La forme exacte est jugee par parseIdentifier. */
export const IDENTIFIER_PATTERN = /^(\+[1-9][0-9]{7,14}|[^\s@]+@[^\s@]+\.[^\s@]+)$/;

const IDENTIFIER_DOC = {
  example: '+237690000001',
  description:
    "Numero au format E.164 (le formulaire compose l'indicatif depuis GET /v1/countries ; aucun pays n'est suppose) OU adresse e-mail. Normalisation serveur : numero sans espaces, adresse en minuscules.",
};

export class LoginDto {
  @ApiProperty({ ...IDENTIFIER_DOC, maxLength: 254, pattern: IDENTIFIER_PATTERN.source })
  @IsString()
  @MaxLength(254)
  @Matches(IDENTIFIER_PATTERN, { message: 'numero (avec indicatif) ou adresse e-mail attendu' })
  identifier: string;

  @ApiProperty({ format: 'password', writeOnly: true, minLength: 1, maxLength: PASSWORD_MAX, description: "Mot de passe a verifier : la politique ne s'applique pas a la connexion (un mot de passe faux rend 401, jamais 422)." })
  @IsString()
  @MinLength(1)
  @MaxLength(RAW_PASSWORD_GUARD)
  password: string;
}

export class IdentifierDto {
  @ApiProperty({ ...IDENTIFIER_DOC, maxLength: 254, pattern: IDENTIFIER_PATTERN.source })
  @IsString()
  @MaxLength(254)
  @Matches(IDENTIFIER_PATTERN, { message: 'numero (avec indicatif) ou adresse e-mail attendu' })
  identifier: string;
}

const NEW_PASSWORD_DOC = {
  format: 'password',
  writeOnly: true,
  minLength: PASSWORD_MIN,
  maxLength: PASSWORD_MAX,
  description:
    'Nouveau mot de passe : 8 a 128 caracteres (points de code apres NFKC), aucune regle de composition, espaces admis. Refuse (422 AUTH-PASSWORD-POLICY) s il est courant ou egal au numero ou a l adresse.',
};

export class PasswordResetDto {
  @ApiProperty({ pattern: LINK_TOKEN_PATTERN.source, description: 'Jeton du lien (43 caracteres base64url), lu par la page dans le fragment #t=' })
  @IsString()
  @Matches(LINK_TOKEN_PATTERN, { message: 'jeton invalide' })
  token: string;

  // La longueur est jugee par la politique (422 AUTH-PASSWORD-POLICY, raison too_short / too_long) : seul le garde-fou de taille est ici.
  @ApiProperty(NEW_PASSWORD_DOC)
  @IsString()
  @MaxLength(RAW_PASSWORD_GUARD)
  password: string;
}

export class ChangePasswordDto {
  @ApiPropertyOptional({ format: 'password', writeOnly: true, minLength: 1, maxLength: PASSWORD_MAX, description: 'Obligatoire si le compte a deja un mot de passe.' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(RAW_PASSWORD_GUARD)
  current_password?: string;

  @ApiProperty(NEW_PASSWORD_DOC)
  @IsString()
  @MaxLength(RAW_PASSWORD_GUARD)
  new_password: string;
}

/** Reponse de POST /auth/password/forgot : identique dans tous les cas. */
export class SentView {
  @ApiProperty({ example: true, description: 'Toujours true.' }) sent: boolean;
  @ApiProperty({ type: 'integer', example: 60, description: "Secondes avant de proposer un nouvel envoi." }) retry_after_s: number;
  @ApiPropertyOptional({ description: "Hors production seulement (AUTH_DEV_ECHO_LINKS), si un lien a reellement ete emis." }) dev_link?: string;
}

export class PasswordResetView {
  @ApiProperty({ example: 'mot_de_passe_change' }) status: 'mot_de_passe_change';
}
