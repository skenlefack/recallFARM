import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { forbiddenKeyPaths } from './forbidden-keys';
import { Errors } from '../common/errors';

/**
 * Global pipe, before the ValidationPipe: refuses a body or a query that carries `__proto__`, `constructor` or `prototype`
 * as an own key at any depth (422 VALIDATION_ERROR, `fields` = path of the key).
 * Why: class-transformer 0.5.1 takes an own `constructor` key for the class of the object (`value.constructor !== Object`) and
 * calls `new` on it, a 500 on every route with a validated DTO (constat h1); `__proto__` it drops silently, so a setting would be
 * accepted and lost. No legitimate payload of the API uses these names (contre-revue resolution-f n2, Q-PAR-WF-06).
 */
@Injectable()
export class ForbiddenKeysPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body' && metadata.type !== 'query') return value;
    const paths = forbiddenKeyPaths(value);
    if (!paths.length) return value;
    const fields: Record<string, string> = {};
    for (const p of paths.slice(0, 20)) fields[p] = 'clé interdite';
    throw Errors.validation(fields);
  }
}
