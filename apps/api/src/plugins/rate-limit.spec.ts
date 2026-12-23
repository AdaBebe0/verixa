import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import supertest from "supertest";
import { describe, expect, it } from "vitest";

import { handleApiError } from "../http/error-response.js";

import { clientKey, registerRateLimit, routeKey } from "./rate-limit.js";

interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string };
}

describe("rateLimitPlugin", () => {
  it("enforces the default limit per client", async () => {
    const app = Fastify();
    app.setErrorHandler(handleApiError);
    registerRateLimit(app, {
      defaultMax: 2,
      defaultTimeWindowMs: 10_000,
    });

    app.get("/test", () => ({ status: "ok" }));
    await app.ready();

    // First request - allowed
    const res1 = await supertest(app.server).get("/test").set("x-user-id", "user_1");
    expect(res1.status).toBe(200);
    expect(res1.headers["x-ratelimit-remaining"]).toBe("1");

    // Second request - allowed
    const res2 = await supertest(app.server).get("/test").set("x-user-id", "user_1");
    expect(res2.status).toBe(200);
    expect(res2.headers["x-ratelimit-remaining"]).toBe("0");

    // Third request - rate limited
    const res3 = await supertest(app.server).get("/test").set("x-user-id", "user_1");
    expect(res3.status).toBe(429);
    expect(res3.headers["retry-after"]).toBeDefined();
    expect((res3.body as ApiErrorBody).error.code).toBe("RATE_LIMITED");

    // A client-supplied x-user-id is not an identity: changing it does not reset the limit
    const resDifferentUser = await supertest(app.server).get("/test").set("x-user-id", "user_2");
    expect(resDifferentUser.status).toBe(429);

    await app.close();
  });

  it("allows sensitive routes to configure stricter limits", async () => {
    const app = Fastify();
    app.setErrorHandler(handleApiError);
    registerRateLimit(app, {
      defaultMax: 50,
      defaultTimeWindowMs: 60_000,
    });

    app.post(
      "/auth/sensitive",
      {
        config: {
          rateLimit: {
            max: 1,
            timeWindowMs: 60_000,
          },
        },
      },
      () => ({ status: "ok" }),
    );
    await app.ready();

    const res1 = await supertest(app.server).post("/auth/sensitive").set("x-api-key", "key_abc");
    expect(res1.status).toBe(200);

    const res2 = await supertest(app.server).post("/auth/sensitive").set("x-api-key", "key_abc");
    expect(res2.status).toBe(429);
    expect(res2.headers["retry-after"]).toBeDefined();
    expect((res2.body as ApiErrorBody).error.code).toBe("RATE_LIMITED");

    await app.close();
  });

  describe("bypass attempts", () => {
    async function limitedApp(): Promise<FastifyInstance> {
      const app = Fastify();
      app.setErrorHandler(handleApiError);
      registerRateLimit(app, { defaultMax: 1, defaultTimeWindowMs: 60_000 });
      app.get("/items/:id", () => ({ status: "ok" }));
      await app.ready();
      return app;
    }

    it("does not reset the limit when x-user-id or x-api-key changes", async () => {
      const app = await limitedApp();
      expect(
        (await app.inject({ url: "/items/1", headers: { "x-user-id": "a" } })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ url: "/items/1", headers: { "x-user-id": "b" } })).statusCode,
      ).toBe(429);
      expect(
        (await app.inject({ url: "/items/1", headers: { "x-api-key": "k1" } })).statusCode,
      ).toBe(429);
      await app.close();
    });

    it("does not reset the limit when the query string or path parameter changes", async () => {
      const app = await limitedApp();
      expect((await app.inject({ url: "/items/1" })).statusCode).toBe(200);
      expect((await app.inject({ url: "/items/1?x=1" })).statusCode).toBe(429);
      expect((await app.inject({ url: "/items/2" })).statusCode).toBe(429);
      await app.close();
    });

    it("counts each client IP separately", async () => {
      const app = await limitedApp();
      expect((await app.inject({ url: "/items/1", remoteAddress: "10.0.0.1" })).statusCode).toBe(
        200,
      );
      expect((await app.inject({ url: "/items/1", remoteAddress: "10.0.0.2" })).statusCode).toBe(
        200,
      );
      expect((await app.inject({ url: "/items/1", remoteAddress: "10.0.0.1" })).statusCode).toBe(
        429,
      );
      await app.close();
    });
  });

  describe("routeKey and clientKey", () => {
    function fakeRequest(partial: Record<string, unknown>): FastifyRequest {
      return partial as unknown as FastifyRequest;
    }

    it("uses the method and route pattern, or a shared bucket for unmatched requests", () => {
      expect(routeKey(fakeRequest({ method: "GET", routeOptions: { url: "/items/:id" } }))).toBe(
        "GET /items/:id",
      );
      expect(routeKey(fakeRequest({ method: "GET", routeOptions: {} }))).toBe("GET (unmatched)");
    });

    it("prefers a principal set by server-side authentication over the IP", () => {
      expect(
        clientKey(
          fakeRequest({ ip: "10.0.0.1", principal: { userId: "svc_1", permissions: new Set() } }),
        ),
      ).toBe("principal:svc_1");
      expect(clientKey(fakeRequest({ ip: "10.0.0.1", headers: { "x-user-id": "u" } }))).toBe(
        "ip:10.0.0.1",
      );
    });
  });
});
