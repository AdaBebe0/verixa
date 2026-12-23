import { LOG_LEVELS, MAX_OVERRIDE_SECONDS, type LogLevelStatus } from "@verixa/observability";
import { Result } from "@verixa/shared-kernel";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import { z } from "zod";

import type { Container } from "../composition-root.js";
import { sendApiError, sendError } from "../http/error-response.js";
import { registerZodSchema } from "../openapi/zod-registry.js";

/** Permission required, in the operator organization, to read or change the log level. */
export const LOG_LEVEL_PERMISSION = "observability:log-level";

const overrideLogLevelBodyZod = z
  .object({
    level: z.enum(LOG_LEVELS),
    durationSeconds: z.number().int().min(1).max(MAX_OVERRIDE_SECONDS).optional(),
  })
  .strict();

type OverrideLogLevelBody = z.infer<typeof overrideLogLevelBodyZod>;

/** Tighter than the global default: only a handful of operators ever call these. */
const rateLimit = { max: 20, timeWindowMs: 60_000 };

function toResponse(status: LogLevelStatus) {
  return {
    baseLevel: status.baseLevel,
    effectiveLevel: status.effectiveLevel,
    override:
      status.override === null
        ? null
        : {
            actorId: status.override.actorId,
            expiresAt: status.override.expiresAt.toISOString(),
          },
  };
}

export function registerLogLevelRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  container: Container,
): void {
  const bodySchema = registerZodSchema(app, "OverrideLogLevelBody", overrideLogLevelBodyZod);

  // The level is process-wide, so the caller comes from a signed token rather than a header, and
  // the organization comes from config rather than the request. A tenant admin must not be able to
  // change what is logged for every tenant.
  async function authorizedOperator(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<string | undefined> {
    const auth = request.headers.authorization;
    const verified = await container.sessions?.accessTokens.verify(
      auth?.startsWith("Bearer ") === true ? auth.slice(7) : "",
    );
    if (verified === undefined || Result.isErr(verified)) {
      sendApiError(reply, "AUTHENTICATION_FAILED", "Authentication required.");
      return undefined;
    }

    const { userId } = verified.value;
    const organizationId = container.logLevel?.operatorOrganizationId;
    if (
      organizationId === undefined ||
      !(await container.authorization.hasPermission(userId, organizationId, LOG_LEVEL_PERMISSION))
    ) {
      sendApiError(reply, "FORBIDDEN", "Permission denied.");
      return undefined;
    }
    return userId;
  }

  app.get("/log-level", { config: { rateLimit } }, async (request, reply) => {
    try {
      if ((await authorizedOperator(request, reply)) === undefined) return;
      if (container.logLevel === undefined) return;
      return await reply.send(toResponse(container.logLevel.policy.status()));
    } catch (error) {
      sendError(reply, error);
    }
  });

  app.put<{ Body: OverrideLogLevelBody }>(
    "/log-level",
    { schema: { body: bodySchema }, config: { rateLimit } },
    async (request, reply) => {
      try {
        const actorId = await authorizedOperator(request, reply);
        if (actorId === undefined || container.logLevel === undefined) return;
        const result = await container.logLevel.policy.override({ ...request.body, actorId });
        if (Result.isErr(result)) {
          sendApiError(
            reply,
            "VALIDATION_ERROR",
            "An override must be more verbose than the configured level and at most one hour.",
          );
          return;
        }
        return await reply.send(toResponse(result.value));
      } catch (error) {
        sendError(reply, error);
      }
    },
  );

  app.delete("/log-level", { config: { rateLimit } }, async (request, reply) => {
    try {
      const actorId = await authorizedOperator(request, reply);
      if (actorId === undefined || container.logLevel === undefined) return;
      return await reply.send(toResponse(await container.logLevel.policy.clear(actorId)));
    } catch (error) {
      sendError(reply, error);
    }
  });
}
