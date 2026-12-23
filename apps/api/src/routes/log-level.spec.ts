import type { AuthorizationRepository } from "@verixa/authorization";
import { Result } from "@verixa/shared-kernel";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogLevelComponents } from "../composition/log-level.js";
import type { Container } from "../composition-root.js";

import { LOG_LEVEL_PERMISSION, registerLogLevelRoutes } from "./log-level.js";

const OPERATOR_ORG = "org_operator";

async function setup(options: { operatorOrganizationId?: string | undefined } = {}) {
  const target = { level: "info" };
  const execute = vi.fn(() => Promise.resolve(undefined));
  const logLevel = createLogLevelComponents({
    target,
    baseLevel: "info",
    audit: { execute },
    operatorOrganizationId:
      "operatorOrganizationId" in options ? options.operatorOrganizationId : OPERATOR_ORG,
  });
  const container = {
    logLevel,
    sessions: {
      accessTokens: {
        verify: (token: string) =>
          Promise.resolve(
            token.startsWith("valid:")
              ? Result.ok({ userId: token.slice("valid:".length) })
              : Result.err(new Error("bad token")),
          ),
      },
    },
    authorization: {
      hasPermission: (userId: string, organizationId: string, key: string) =>
        Promise.resolve(
          userId === "usr_admin" && organizationId === OPERATOR_ORG && key === LOG_LEVEL_PERMISSION,
        ),
    } as unknown as AuthorizationRepository,
  } as unknown as Container;

  const app = Fastify();
  registerLogLevelRoutes(app, container);
  await app.ready();
  return { app, target, execute, logLevel };
}

const admin = { authorization: "Bearer valid:usr_admin" };

describe("/log-level", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["GET", "PUT", "DELETE"] as const)("requires a verified token for %s", async (method) => {
    const { app, target, execute } = await setup();

    const response = await app.inject({
      method,
      url: "/log-level",
      // A claimed identity header must not count as authentication.
      headers: { "x-user-id": "usr_admin" },
      ...(method === "PUT" ? { payload: { level: "debug" } } : {}),
    });

    expect(response.statusCode).toBe(401);
    expect(target.level).toBe("info");
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses a user without the permission in the operator organization", async () => {
    const { app, target } = await setup();

    const response = await app.inject({
      method: "PUT",
      url: "/log-level",
      headers: { authorization: "Bearer valid:usr_member", "x-organization-id": OPERATOR_ORG },
      payload: { level: "debug" },
    });

    expect(response.statusCode).toBe(403);
    expect(target.level).toBe("info");
  });

  it("is closed to everyone when no operator organization is configured", async () => {
    const { app } = await setup({ operatorOrganizationId: undefined });

    const response = await app.inject({ method: "GET", url: "/log-level", headers: admin });

    expect(response.statusCode).toBe(403);
  });

  it("overrides, audits, and reverts on expiry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { app, target, execute } = await setup();

    const response = await app.inject({
      method: "PUT",
      url: "/log-level",
      headers: admin,
      payload: { level: "debug", durationSeconds: 60 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ baseLevel: "info", effectiveLevel: "debug" });
    expect(target.level).toBe("debug");
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "log_level.overridden",
        actorId: "usr_admin",
      }),
    );

    await vi.advanceTimersByTimeAsync(60_000);

    expect(target.level).toBe("info");
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "log_level.reverted",
        metadata: { from: "debug", to: "info", reason: "expired" },
      }),
    );
  });

  it("lets an operator clear an override early", async () => {
    const { app, target, logLevel } = await setup();
    await app.inject({
      method: "PUT",
      url: "/log-level",
      headers: admin,
      payload: { level: "trace" },
    });

    const response = await app.inject({ method: "DELETE", url: "/log-level", headers: admin });

    expect(response.json()).toMatchObject({ effectiveLevel: "info", override: null });
    expect(target.level).toBe("info");
    logLevel.policy.dispose();
  });

  it.each([{ level: "warn" }, { level: "verbose" }, { level: "debug", durationSeconds: 86_400 }])(
    "rejects %o",
    async (payload) => {
      const { app, target } = await setup();

      const response = await app.inject({
        method: "PUT",
        url: "/log-level",
        headers: admin,
        payload,
      });

      expect(response.statusCode).toBe(400);
      expect(target.level).toBe("info");
    },
  );
});
