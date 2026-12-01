import { ValidationError, ValidationPipe, ValidationPipeOptions } from '@nestjs/common';
import { Errors } from './errors';

/** Flattens class-validator errors into `fields` (path -> message). */
export function flatten(errors: ValidationError[], prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const e of errors) {
    const path = prefix ? (/^\d+$/.test(e.property) ? `${prefix}[${e.property}]` : `${prefix}.${e.property}`) : e.property;
    if (e.constraints) {
      const c = Object.entries(e.constraints);
      out[path] = c.some(([k]) => k === 'whitelistValidation') ? 'champ non autorisé' : c.map(([, v]) => v).join('; ');
    }
    if (e.children?.length) flatten(e.children, path, out);
  }
  return out;
}

/** The options of the global ValidationPipe (bootstrap.configureApp) and of the validations done by hand after a signature check. */
export const VALIDATION_PIPE_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  exceptionFactory: (errors) => Errors.validation(flatten(errors)),
};

export const globalValidationPipe = (): ValidationPipe => new ValidationPipe(VALIDATION_PIPE_OPTIONS);
