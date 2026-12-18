# Horizontal Scale Readiness

Issue #409 (roadmap 455). This document records the audit of `apps/api` for
process-local state that breaks when more than one instance serves traffic, the
adapters that now hold that state, and the assumptions a deployment still has
to honour.

Running two API processes without crashing is not the same property as being
stateless. A session cache, a rate-limit bucket, or an in-flight WebAuthn
challenge kept only in one process works perfectly in development and fails as
soon as a load balancer sends the follow-up request to another replica. The
audit therefore looks for state that is _correctness-relevant_, not just state
that exists.

## Scale test topology

`infra/docker/docker-compose.scale-test.yml` runs two production API images,
`api-1` and `api-2`, behind a round-robin nginx load balancer. Both instances
share one Postgres, one Redis, the same session signing secret, and
`TRUST_PROXY=true`, so no request depends on which replica receives it. No
sticky sessions or `ip_hash` directives are used on purpose.

```bash
docker compose -f infra/docker/docker-compose.scale-test.yml up --build
for i in 1 2 3 4; do
  curl -s http://localhost:8080/version
  echo
done
```

The responses alternate between `{"version":"api-1"}` and
`{"version":"api-2"}`. The load balancer configuration is in
`infra/docker/scale-test-nginx.conf`; unlike the TLS production proxy it keeps
HTTP because it exists only to exercise balancing and shared state.

For database-backed integration coverage, point the test suite at the same
Postgres and Redis containers:

```bash
SCALE_TEST_DATABASE_URL=postgres://verixa:verixa@localhost:5433/verixa_test
DATABASE_URL="$SCALE_TEST_DATABASE_URL" pnpm --filter @verixa/database run db:migrate:deploy
TEST_DATABASE_URL="$SCALE_TEST_DATABASE_URL" \
TEST_REDIS_URL=redis://localhost:6380 \
REQUIRE_DATABASE_TESTS=1 REQUIRE_REDIS_TESTS=1 \
  pnpm --filter @verixa/integration-tests run test
```

The integration suites build the Fastify app in-process, so this run verifies
the shared persistence layer rather than nginx balancing. The `curl /version`
loop above verifies that requests actually reach both replicas. A sticky
session or instance-local counter would show up as a mismatch between the
two checks: the same token, challenge, or lockout would work on one replica
and fail on the other.

## Audit checklist

| Area                               | State before this change                                                                                     | Production wiring now                                                                                               | Why this choice                                                                                                                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session storage                    | Prisma rows, but revocation and session audit were in memory; nothing read `SESSION_MAX_CONCURRENT_SESSIONS` | Prisma sessions, `RedisRevocationList`, `StructuredSessionAuditLogger`, and the configured concurrent-session limit | Sessions and refresh tokens are durable relational data. A revocation deny-list is read on every protected request, so it belongs in shared Redis with fail-closed behavior. Audit events go to the structured log stream instead of a per-process array.          |
| Session revocation on logout/reset | `NoSessionsRevoker` did nothing; `LogoutEverywhere` was not wired                                            | `LogoutEverywhere` plus `SessionsPackageRevoker` share `RedisRevocationList` across instances                       | Password reset and "log out everywhere" must revoke tokens on every replica, not only the one that handled the request.                                                                                                                                            |
| Credential rate-limit counters     | Per-process `Map`                                                                                            | Shared Redis fixed-window script in `composition/redis-fixed-window.ts`                                             | Two replicas each allowing the full quota doubles the effective limit. The Lua script increments and sets expiry atomically, avoiding a key with no TTL if the process dies between commands.                                                                      |
| HTTP rate-limit counters           | Per-process `RateLimiterStore`; Redis path used non-atomic `INCR` and `PTTL`                                 | `RateLimiterStore` uses the same atomic fixed-window script and inherits `container.redis` in `buildApp`            | Route limits must be global across replicas, and an in-memory fallback in production would silently make limits per-instance.                                                                                                                                      |
| Brute-force attempt counters       | Per-process `InMemoryBruteForceAttemptStore`                                                                 | `RedisBruteForceAttemptStore` with an atomic Lua update                                                             | Password spraying and unknown-account lockouts need a shared view. The script preserves the longer of the existing and incoming lockout so concurrent failures cannot shorten an active ban.                                                                       |
| WebAuthn challenges                | In-memory map                                                                                                | Redis keys with TTL plus an atomic consume script, retaining a grace period for expired-challenge reporting         | A ceremony starts on one replica and finishes on another. Redis TTL removes abandoned challenges without a cleanup job; the consume script makes single use atomic across instances.                                                                               |
| WebAuthn credentials               | In-memory map                                                                                                | `RedisWebAuthnCredentialRepository` with credential, user, and MFA-method indexes                                   | The durable WebAuthn credential table has not been migrated. Redis is already persisted with AOF in production, and the indexes support every lookup the use cases perform.                                                                                        |
| MFA methods                        | In-memory `InMemoryMfaMethodRepository`                                                                      | `PrismaMfaMethodRepository`                                                                                         | MFA method records already have a Prisma model and must survive restarts and be visible to every instance.                                                                                                                                                         |
| Compliance cases                   | In-memory `InMemoryComplianceCaseRepository`                                                                 | `RedisComplianceCaseRepository` with an atomic Lua compare-and-set on version and organization                      | A governance case opened on one instance must be visible and approvable on another. The Lua script enforces the same optimistic-concurrency contract as the in-memory adapter.                                                                                     |
| Authorization, identity, audit     | Prisma repositories                                                                                          | Unchanged Prisma repositories                                                                                       | Already shared through Postgres; no process-local copy participates in decisions.                                                                                                                                                                                  |
| Caches                             | No cross-request application cache                                                                           | None added                                                                                                          | Phase 23's caching strategy (roadmap 446 / #400) is still open. Adding an uncoordinated in-process cache now would create a new consistency problem without a stampede-protection design.                                                                          |
| Local files and temp directories   | No request-path writes                                                                                       | None added                                                                                                          | Logs, CSP reports, and audit events go to stdout/stderr or Postgres. The API does not upload, extract, or stage files, so there is no shared filesystem requirement.                                                                                               |
| Idempotency storage                | Plugin supports Redis or an in-memory map, but is not registered on the server                               | Documented as unused                                                                                                | Registering it is outside this issue. If it is enabled later, it must receive the shared Redis client rather than run in memory.                                                                                                                                   |
| Domain event publishers            | Per-process publishers                                                                                       | Still per-process                                                                                                   | The event bus is not a cross-instance transport. Audit subscribers persist through the shared audit repository, and the governance publisher currently has no cross-process subscribers. This remains an accepted residual risk until a durable outbox/bus exists. |

## Redis failure behavior and accepted residual risks

**Redis is a shared dependency, not a cache that can silently disappear.**
Revocation checks fail closed: if Redis is unreachable, a session is treated as
revoked rather than admitted. That trades availability of token validation for
not re-admitting a stolen token, which is the right bias for a security
primitive, but operators must alert on Redis health and size it with headroom.
The readiness endpoint owns surfacing dependency failures (roadmap 457).

The in-memory adapters remain in the composition root for `NODE_ENV=test` and
for deployments that explicitly inject no Redis client. They are not a
production fallback: an instance that quietly fell back to memory after a Redis
outage would make lockouts, limits, and WebAuthn challenges instance-local
again. Startup wiring chooses the adapter once; there is no per-request
downgrade.

Several lower-impact pieces stay per-process and are accepted for now:

- `CaptchaTriggerPolicy` counters are process-local, and the HTTP request path
  currently does not consult the policy for enforcement. Moving it to Redis is
  worthwhile when CAPTCHA enforcement is wired into routes.
- The MFA method domain still has no server-side replay/lockout state beyond
  the shared brute-force store already used by credential login and password
  reset. MFA endpoints must adopt that same store when exposed over HTTP.
- `SESSION_MAX_CONCURRENT_SESSIONS` eviction is read-then-write across
  instances. Two simultaneous logins for the same user can transiently exceed
  the limit before one eviction settles; a database constraint or advisory lock
  should replace the loop if the limit becomes a hard security control.
- `AUDIT_BATCHED_WRITES=1` intentionally keeps a bounded per-process queue. Its
  loss window and shutdown requirement are documented in
  [`audit-write-throughput.md`](./audit-write-throughput.md); batching is not a
  shared event bus.
- Compliance cases stored in Redis require an eviction policy that does not
  drop governance keys (`noeviction` or an explicit key policy in managed
  Redis). Moving them to a Postgres table is the long-term fit once the table is
  designed.

## Deployment contract

A deployment that wants correct horizontal behavior must provide all of the
following to every replica:

- the same `DATABASE_URL`;
- the same `REDIS_URL` with persistence enabled;
- the same `SESSION_ACCESS_TOKEN_SECRET`;
- `TRUST_PROXY=true` when a load balancer terminates client connections, so
  forwarded IP and protocol are consistent;
- matching `SESSION_MAX_CONCURRENT_SESSIONS` and rate-limit configuration.

The scale-test Compose file supplies all of these explicitly, which is also the
checklist to copy into a Kubernetes Deployment or ECS service definition.
