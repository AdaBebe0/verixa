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

import {
  getPolicyTemplate,
  instantiatePolicyTemplate,
  listPolicyTemplates,
  type PolicyTemplate,
} from "../../domain/policy-templates.js";
import type { OrganizationId } from "../../domain/policy.js";

import type { PermissionCheck } from "./compliance-case-routes.js";

export const POLICY_TEMPLATE_PERMISSIONS = {
  read: "policy-templates:read",
  write: "policy-templates:write",
} as const;

export interface PolicyTemplateRouteDependencies {
  readonly permissions: PermissionCheck;
}

const FORBIDDEN_BODY = {
  error: { code: "FORBIDDEN", message: "You do not have permission to perform this action." },
} as const;

const id = { type: "string", minLength: 1, maxLength: 128 } as const;
const orgParams = {
  type: "object",
  required: ["orgId"],
  additionalProperties: false,
  properties: { orgId: id },
} as const;
const templateParams = {
  type: "object",
  required: ["orgId", "templateId"],
  additionalProperties: false,
  properties: { orgId: id, templateId: id },
} as const;
const instantiateBody = {
  type: "object",
  additionalProperties: false,
  properties: { name: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

function toResponse(t: PolicyTemplate) {
  return {
    id: t.id,
    version: t.version,
    name: t.name,
    description: t.description,
    ruleset: t.ruleset,
  };
}

/**
 * Registers `/organizations/:orgId/policy-templates/*`, mounted under
 * `/admin`. Handlers only translate HTTP to the domain and back: catalog
 * reads and draft instantiation live in `domain/policy-templates.ts`.
 * Caller identification follows the compliance-case routes (`x-user-id`
 * behind the session layer) until the principal plugin lands.
 */
export function registerPolicyTemplateRoutes<TLogger extends FastifyBaseLogger>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    TLogger
  >,
  deps: PolicyTemplateRouteDependencies,
): void {
  const base = "/organizations/:orgId/policy-templates";

  async function authorize(
    request: FastifyRequest,
    reply: FastifyReply,
    organizationId: string,
    permission: string,
  ): Promise<boolean> {
    const header = request.headers["x-user-id"];
    const userId = Array.isArray(header) ? header[0] : header;
    if (
      userId === undefined ||
      userId === "" ||
      !(await deps.permissions.hasPermission(userId, organizationId, permission))
    ) {
      await reply.code(403).send(FORBIDDEN_BODY);
      return false;
    }
    return true;
  }

  app.get<{ Params: { orgId: string } }>(
    base,
    { schema: { params: orgParams } },
    async (request, reply) => {
      if (
        !(await authorize(request, reply, request.params.orgId, POLICY_TEMPLATE_PERMISSIONS.read))
      )
        return reply;
      return reply.send({ items: listPolicyTemplates().map(toResponse) });
    },
  );

  app.get<{ Params: { orgId: string; templateId: string } }>(
    `${base}/:templateId`,
    { schema: { params: templateParams } },
    async (request, reply) => {
      if (
        !(await authorize(request, reply, request.params.orgId, POLICY_TEMPLATE_PERMISSIONS.read))
      )
        return reply;
      const template = getPolicyTemplate(request.params.templateId);
      return template === undefined
        ? reply
            .code(404)
            .send({ error: { code: "NOT_FOUND", message: "Policy template not found." } })
        : reply.send(toResponse(template));
    },
  );

  app.post<{
    Params: { orgId: string; templateId: string };
    Body: { name?: string };
  }>(
    `${base}/:templateId/instantiate`,
    { schema: { params: templateParams, body: instantiateBody } },
    async (request, reply) => {
      if (
        !(await authorize(request, reply, request.params.orgId, POLICY_TEMPLATE_PERMISSIONS.write))
      )
        return reply;
      const result = instantiatePolicyTemplate({
        templateId: request.params.templateId,
        organizationId: request.params.orgId as OrganizationId,
        ...(request.body?.name === undefined ? {} : { name: request.body.name }),
      });
      if (Result.isErr(result)) {
        return reply
          .code(result.error.httpStatusHint)
          .send({ error: { code: result.error.code, message: result.error.message } });
      }
      const { policy, template } = result.value;
      return reply.code(201).send({
        id: policy.id,
        organizationId: policy.organizationId,
        name: policy.name,
        status: policy.status,
        version: policy.version,
        ruleset: policy.ruleset,
        template: { id: template.id, version: template.version },
      });
    },
  );
}
