import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * The parsed JSON body, untouched: neither the global ForbiddenKeysPipe nor the ValidationPipe run on a custom decorator.
 * For the webhooks (payment, connectors): the signature is verified FIRST by the handler, then the payload is read or validated
 * by hand. Before it, a payload would be refused (422) or crash a transform, and the provider would retry forever (revue v9 m4).
 * Declare the body in the OpenAPI document with @ApiBody.
 */
export const UnvalidatedBody = createParamDecorator((_data: unknown, ctx: ExecutionContext): Record<string, unknown> => {
  return ctx.switchToHttp().getRequest<{ body: Record<string, unknown> }>().body; // same value as @Body() gives
});
