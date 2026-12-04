import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser } from '../../common/auth';
import type { AuthUser } from '../../common/auth';
import { config } from '../../config';
import { PaymentSecretsService } from './secrets.service';

const SECRET_NAME = /^[a-z0-9_]{1,40}$/;

/** SecretSetDto of the contract. `value` is write-only: never returned, never logged (class-validator messages never cite it). */
export class SecretSetDto {
  @ApiProperty({ minimum: 1, description: 'Brouillon auquel rattacher cette generation' }) @IsInt() @Min(1) version: number;
  @ApiProperty({ minLength: 1, maxLength: 4096, writeOnly: true, description: 'Jamais renvoye, jamais journalise.' })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  value: string;
}

export class SecretImportEnvDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) version: number;
  @ApiProperty({ type: [String], minItems: 1, maxItems: 20 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(SECRET_NAME, { each: true })
  names: string[];
}

/** Writes are rare (a few per aggregator and year): a tight bound limits guessing and abuse of a stolen session. */
const WRITE_THROTTLE = { default: { limit: () => Math.max(30, Math.floor(config().throttleLimit / 10)), ttl: 60_000 } };

/**
 * Secrets of an aggregator (ADR-017 D2, task S-04). Contract: docs/contracts/paiement-agregateurs.openapi.json.
 * Read: `platform_admin` or `ops` (state only); write: `platform_admin`. No answer ever carries a value.
 */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payment-aggregators')
export class PaymentSecretsController {
  constructor(private readonly svc: PaymentSecretsService) {}

  @Get(':code/secrets')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Etat des secrets : defini, source, generation, kid, date, auteur, indice. Jamais la valeur.' })
  list(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.svc.list(user, code);
  }

  @Post(':code/secrets/import-env')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle(WRITE_THROTTLE)
  @ApiOperation({ summary: 'Import unique des variables declarees par le modele vers le magasin chiffre, rattache a un brouillon ; le brouillon passe a ${secret:nom} (R6).' })
  importEnv(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: SecretImportEnvDto) {
    return this.svc.importEnv(user, code, dto.version, dto.names);
  }

  @Put(':code/secrets/:name')
  @HttpCode(204)
  @Throttle(WRITE_THROTTLE)
  @ApiOperation({ summary: 'Nouvelle generation du secret, rattachee au brouillon indique (effective a son activation). Ecriture seule.' })
  async set(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('name') name: string, @Body() dto: SecretSetDto) {
    await this.svc.set(user, code, name, dto.version, dto.value);
  }
}

@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payment-secrets')
export class PaymentKeyringController {
  constructor(private readonly svc: PaymentSecretsService) {}

  @Get('keyring')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Cles maitresses connues (kid seulement) et nombre de secrets et de versions par kid, pour la rotation' })
  keyring(@CurrentUser() user: AuthUser) {
    return this.svc.keyring(user);
  }
}
