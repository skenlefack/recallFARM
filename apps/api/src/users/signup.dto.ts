import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmptyObject, IsOptional, IsString, Length, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { LINK_TOKEN_PATTERN } from './link-tokens';
import { RAW_PASSWORD_GUARD } from './auth-password.dto';
import { PASSWORD_MAX, PASSWORD_MIN } from './password-policy';

/** UUID v4 cree par le client (cle d'idempotence). */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Numero E.164 (motif de common/text.ts). */
export const PHONE_E164_PATTERN = /^\+[1-9][0-9]{7,14}$/;

export class ConsentChoiceDto {
  @ApiProperty() @IsBoolean() granted: boolean;
  @ApiProperty({ minLength: 1, maxLength: 40 }) @IsString() @Length(1, 40) text_version: string;
}

export class RegisterConsentsDto {
  @ApiProperty({ type: ConsentChoiceDto, description: 'Obligatoire et accepte (EF-CON-01) ; text_version = version rendue par GET /v1/legal/texts.' })
  @ValidateNested()
  @Type(() => ConsentChoiceDto)
  @IsNotEmptyObject()
  cgu_confidentialite: ConsentChoiceDto;

  @ApiPropertyOptional({ type: ConsentChoiceDto }) @IsOptional() @ValidateNested() @Type(() => ConsentChoiceDto) messages_sms?: ConsentChoiceDto;
  @ApiPropertyOptional({ type: ConsentChoiceDto }) @IsOptional() @ValidateNested() @Type(() => ConsentChoiceDto) messages_whatsapp?: ConsentChoiceDto;
  @ApiPropertyOptional({ type: ConsentChoiceDto }) @IsOptional() @ValidateNested() @Type(() => ConsentChoiceDto) surveillance_agregats?: ConsentChoiceDto;
}

export class RegisterDto {
  @ApiProperty({ format: 'uuid', pattern: UUID_V4.source, description: "UUID v4 cree par le client, reutilise pour toute relance reseau (idempotence)." })
  @IsString()
  @Matches(UUID_V4, { message: 'UUID v4 attendu' })
  id: string;

  @ApiProperty({ example: '+237690000001', pattern: PHONE_E164_PATTERN.source, description: 'E.164. Numero NON prouve (aucun SMS) : phone_verified_at reste nul.' })
  @IsString()
  @MaxLength(20)
  @Matches(PHONE_E164_PATTERN, { message: 'numero au format international attendu (ex. +237690000001)' })
  phone: string;

  @ApiProperty({ format: 'email', maxLength: 254, pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' })
  @IsString()
  @MaxLength(254)
  email: string;

  @ApiProperty({
    format: 'password',
    writeOnly: true,
    minLength: PASSWORD_MIN,
    maxLength: PASSWORD_MAX,
    description: 'Nouveau mot de passe : 8 a 128 caracteres, aucune regle de composition. Refuse (422 AUTH-PASSWORD-POLICY) s il est courant ou egal au numero ou a l adresse.',
  })
  @IsString()
  @MaxLength(RAW_PASSWORD_GUARD)
  password: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 120 }) @IsOptional() @IsString() @MinLength(1) @MaxLength(120) full_name?: string;
  @ApiPropertyOptional({ enum: ['fr', 'en'], description: 'Langue des messages (defaut fr).' }) @IsOptional() @IsIn(['fr', 'en']) locale?: 'fr' | 'en';

  @ApiProperty({ type: RegisterConsentsDto })
  @ValidateNested()
  @Type(() => RegisterConsentsDto)
  @IsNotEmptyObject()
  consents: RegisterConsentsDto;
}

export class RegisterAcceptedView {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'lien_envoye' }) status: 'lien_envoye';
  @ApiProperty({ type: 'integer', minimum: 1, description: 'Validite du lien de confirmation (86 400 s).' }) expires_in_s: number;
  @ApiProperty({ type: 'integer', minimum: 0, description: 'Attente avant un renvoi (POST /v1/auth/email/resend).' }) retry_after_s: number;
  @ApiPropertyOptional({ description: 'Hors production seulement (AUTH_DEV_ECHO_LINKS), si un lien a reellement ete emis.' }) dev_link?: string;
}

export class EmailVerifyDto {
  @ApiProperty({ pattern: LINK_TOKEN_PATTERN.source, description: '32 octets aleatoires en base64url sans remplissage, lus par la page dans le fragment #t= du lien.' })
  @IsString()
  @Matches(LINK_TOKEN_PATTERN, { message: 'jeton invalide' })
  token: string;

  @ApiProperty({ enum: ['apercu', 'confirmer', 'refuser'], description: 'apercu : sans effet ; confirmer : cree le compte ; refuser : consomme le lien sans rien creer. Obligatoire : un client ne confirme jamais par defaut.' })
  @IsIn(['apercu', 'confirmer', 'refuser'])
  action: 'apercu' | 'confirmer' | 'refuser';

  @ApiPropertyOptional({ format: 'password', writeOnly: true, minLength: 1, description: "Mot de passe saisi a l'inscription : obligatoire pour confirmer, interdit pour apercu et refuser." })
  @IsOptional()
  @IsString()
  @MinLength(1) // revue A2 : une chaine vide est une entree invalide (422), jamais un calcul scrypt
  @MaxLength(RAW_PASSWORD_GUARD)
  password?: string;
}

export class LinkPreviewView {
  @ApiProperty({ enum: ['inscription', 'changement_adresse'] }) purpose: 'inscription' | 'changement_adresse';
  @ApiProperty({ example: '+237 ••• ••• •01', description: 'Indicatif, un point par chiffre cache, puis les deux derniers chiffres.' }) phone_masked: string;
  @ApiProperty({ type: String, nullable: true, maxLength: 2, description: 'Initiale du nom saisi, ou null.' }) name_initial: string | null;
  @ApiProperty({ format: 'date-time', description: 'Heure de la demande (UTC).' }) requested_at: string;
}

export class EmailVerifiedView {
  @ApiProperty({ enum: ['compte_cree', 'adresse_confirmee', 'demande_refusee'] }) status: 'compte_cree' | 'adresse_confirmee' | 'demande_refusee';
  @ApiProperty({ enum: ['essai_demarre', 'essai_deja_utilise', 'essai_indisponible'], nullable: true }) trial: 'essai_demarre' | 'essai_deja_utilise' | 'essai_indisponible' | null;
  @ApiProperty({ type: String, format: 'date', nullable: true, description: 'Dernier jour inclus de l essai (YYYY-MM-DD, fuseau du pays) quand trial = essai_demarre, sinon null.' }) trial_last_day: string | null;
}
