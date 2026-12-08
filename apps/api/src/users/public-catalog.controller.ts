import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiPropertyOptional, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Public } from '../common/auth';
import { Errors } from '../common/errors';
import { ParamsService } from '../params/params.service';
import { SignupService } from './signup.service';
import { LEGAL_LANGS, LEGAL_TYPES, currentLegalText } from './legal-texts';

export class LegalTextQuery {
  @ApiProperty({ enum: LEGAL_TYPES }) @IsIn(LEGAL_TYPES as unknown as string[]) type: string;
  @ApiPropertyOptional({ enum: LEGAL_LANGS, default: 'fr' }) @IsOptional() @IsIn(LEGAL_LANGS as unknown as string[]) lang?: string;
}

export class NationalNumberRuleView {
  @ApiPropertyOptional({ type: [String] }) prefixes?: string[];
  @ApiProperty({ type: 'integer', minimum: 4, maximum: 14 }) length: number;
}

export class CountryView {
  @ApiProperty({ example: 'CM', pattern: '^[A-Z]{2}$' }) country: string;
  @ApiProperty({ example: 'Cameroun' }) name: string;
  @ApiProperty({ example: '237', description: 'Sans le +.' }) calling_code: string;
  @ApiProperty({ type: [NationalNumberRuleView] }) national_numbers: NationalNumberRuleView[];
  @ApiPropertyOptional() national_example?: string;
  @ApiProperty({ type: [String], example: ['fr', 'en'] }) languages: string[];
}

export class CountriesView {
  @ApiProperty({ type: [CountryView] }) data: CountryView[];
  @ApiProperty({ description: 'Q-WEB-MDP-12 : true si POST /v1/auth/register accepte les inscriptions (meme fonction que la garde SIGNUP-CLOSED) ; toujours true hors production. Indicatif : le serveur decide a l\'envoi.' }) signup_open: boolean;
}

export class LegalTextView {
  @ApiProperty({ enum: LEGAL_TYPES }) type: string;
  @ApiProperty({ minLength: 1, maxLength: 40 }) version: string;
  @ApiProperty({ enum: LEGAL_LANGS }) lang: string;
  @ApiProperty() title: string;
  @ApiProperty({ description: 'Texte complet (Markdown simple).' }) body: string;
  @ApiProperty({ format: 'date-time' }) published_at: string;
  @ApiPropertyOptional({ description: 'Resume lisible affiche a cote de la case (E03).' }) summary?: string;
}

/**
 * Nom d'un pays dans la langue demandee, par la table de regions de la plateforme (Intl) : aucun nom de pays dans le code.
 * Repli : le code ISO.
 */
export function countryName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(code) ?? code;
  } catch {
    // Code ou langue que la table ne connait pas : le code ISO reste lisible.
    return code;
  }
}

/** Langue demandee par `Accept-Language` (la premiere entree, deux lettres), `fr` par defaut. */
export function preferredLang(header: string | undefined): string {
  const first = (header ?? '').split(',')[0]?.trim().toLowerCase().slice(0, 2) ?? '';
  return /^[a-z]{2}$/.test(first) ? first : 'fr';
}

@ApiTags('inscription')
@Controller()
export class PublicCatalogController {
  constructor(
    private readonly params: ParamsService,
    private readonly signup: SignupService,
  ) {}

  /** Q-WEB-INS-01 : un element par pack pays publie (version servie) ; aucun pays dans le code. */
  @Public()
  @Get('countries')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ operationId: 'Countries_list', summary: 'Pays servis et leur indicatif (packs pays publies)' })
  @ApiHeader({ name: 'Accept-Language', required: false, description: 'Langue du nom des pays (fr par defaut).' })
  @ApiOkResponse({ type: CountriesView })
  async countries(@Req() req: Request): Promise<CountriesView> {
    const lang = preferredLang(req.headers['accept-language']);
    const packs = await this.params.publishedPacks();
    const codes = [...new Set(packs.filter((p) => p.level === 'pays' && !p.rollout).map((p) => p.doc.country ?? p.scopeRef).filter((c): c is string => !!c))].sort();
    const data: CountryView[] = [];
    for (const country of codes) {
      const pack = await this.params.countryPack(country);
      const phone = await this.params.countryPhone(country);
      if (!pack || !phone) continue; // pas de bloc phone utilisable : un indicatif ne s'invente pas
      data.push({
        country,
        name: countryName(country, lang),
        calling_code: phone.calling_code,
        national_numbers: phone.national_numbers.map((r) => ({ prefixes: r.prefixes, length: r.length })),
        ...(phone.national_example ? { national_example: phone.national_example } : {}),
        languages: Array.isArray(pack.languages) ? pack.languages : [],
      });
    }
    // L'ETag (Express, sur le corps) change avec les packs ET avec signup_open ; max-age de 60 s : la bascule se voit en moins d'une minute.
    return { data, signup_open: this.signup.isOpen() };
  }

  /** Q-WEB-INS-02 : texte en vigueur d'un type, dans une langue ; `version` = `text_version` des consentements. */
  @Public()
  @Get('legal/texts')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ operationId: 'Legal_text', summary: 'Texte legal en vigueur (CGU, confidentialite)' })
  @ApiOkResponse({ type: LegalTextView })
  @ApiNotFoundResponse({ description: 'Aucun texte publie pour ce type et cette langue.' })
  legal(@Query() q: LegalTextQuery) {
    const text = currentLegalText(q.type, q.lang ?? 'fr');
    if (!text) throw Errors.notFound('Texte');
    return text;
  }
}
