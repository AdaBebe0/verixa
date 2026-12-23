# Ports and Adapters Cookbook

A recipe for adding a port: an interface the application owns, with adapters that satisfy it. Follow it when a use case needs something outside the process, such as a database, a clock, a gateway or a vendor API.

The point is direction. Use cases depend on an interface written in their own terms, and the vendor code depends on that interface too. You can then test a use case without a network and replace a vendor without editing business rules. See [ADR-0001](../../adr/0001-monorepo-and-stack.md) and the [composition root guide](../composition-root.md).

Do not add a port for pure logic. An interface in front of a function with no side effects only adds a file to read.

Three existing ports are used as examples:

| Port                 | Interface                                                                                            | Stub                                                                                                                 | Real adapter                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `RateLimiter`        | [`rate-limiter.ts`](../../../packages/shared-kernel/application/ports/rate-limiter.ts)               | [`noop-rate-limiter.ts`](../../../packages/shared-kernel/infrastructure/adapters/noop-rate-limiter.ts)               | [`rate-limiting.ts`](../../../apps/api/src/composition/rate-limiting.ts)                                             |
| `CaptchaVerifier`    | [`captcha-verifier.ts`](../../../packages/rate-limiting/application/ports/captcha-verifier.ts)       | [`noop-captcha-verifier.ts`](../../../packages/rate-limiting/infrastructure/adapters/noop-captcha-verifier.ts)       | [`http-captcha-verifier.ts`](../../../packages/rate-limiting/infrastructure/adapters/http-captcha-verifier.ts)       |
| `NotificationSender` | [`notification-sender.ts`](../../../packages/notifications/application/ports/notification-sender.ts) | [`noop-notification-sender.ts`](../../../packages/notifications/infrastructure/adapters/noop-notification-sender.ts) | [`http-notification-sender.ts`](../../../packages/notifications/infrastructure/adapters/http-notification-sender.ts) |

## 1. Define the interface

Put it in `packages/<context>/application/ports/`. A port used by several contexts belongs in `shared-kernel`, which is why `RateLimiter` lives there.

- Name operations for what the use case wants (`send`, `verify`, `check`), not for how a vendor does it. No vendor, HTTP or Prisma types may appear in a signature.
- Decide how failure looks, and write it in the doc comment. `CaptchaVerifier.verify` and `NotificationSender.send` return a `Result` with a specific error type, so callers must handle a timeout differently from a rejection. `RateLimiter.check` returns a decision, and the use case raises the error.
- Keep it small. Every method is a method that each adapter and test double has to implement.

## 2. Write a contract test suite

A contract suite states what every adapter must do and runs the same assertions against each one. Without it, the stub drifts from the real adapter and tests pass against behavior that production does not have.

Use `defineContractTests` from [`@verixa/testing-kit`](../../../packages/testing-kit/contract-test.ts), as [`notification-sender.contract.spec.ts`](../../../packages/notifications/infrastructure/testing/notification-sender.contract.spec.ts) does. [`captcha-verifier.contract.spec.ts`](../../../packages/rate-limiting/infrastructure/testing/captcha-verifier.contract.spec.ts) shows the same idea, including the timeout, malformed response and outage cases.

```ts
defineContractTests<CaptchaVerifier>(
  [
    { name: "NoopCaptchaVerifier", factory: () => new NoopCaptchaVerifier() },
    {
      name: "HttpCaptchaVerifier",
      factory: () => new HttpCaptchaVerifier({ secretKey: "test-secret", fetchFn }),
    },
  ],
  (adapter) => {
    it("rejects an empty token", async () => {
      expect(Result.isErr(await adapter().verify(""))).toBe(true);
    });
  },
);
```

Test behavior a caller can observe, not internal calls. Cover success, each documented failure and any state that carries between calls. More detail is in [contract tests](../testing/contract-tests.md).

## 3. Implement a stub adapter

Write it in `infrastructure/adapters/`. It lets local development and use case tests run without credentials or a network. Give it a way to simulate failures, as `NoopCaptchaVerifier` and `NoopNotificationSender` do with `simulatedFailure`; otherwise error paths stay untested.

A stub that always approves is dangerous if it reaches production. `NoopRateLimiter` allows everything and `NoopCaptchaVerifier` accepts almost any token. Name it `Noop...` or `InMemory...` so that review can spot it.

## 4. Implement the real adapter

This is the only place that knows the vendor. In [`HttpCaptchaVerifier`](../../../packages/rate-limiting/infrastructure/adapters/http-captcha-verifier.ts) and [`HttpNotificationSender`](../../../packages/notifications/infrastructure/adapters/http-notification-sender.ts):

- Set a timeout on every outbound call.
- Translate vendor responses and thrown errors into the port's own error types. A raw `fetch` error must not reach a use case.
- Accept the client or `fetch` function as a constructor option, so the contract suite can run it without the network.
- Keep secrets out of logs and error messages.

Then add the real adapter to the contract suite.

## 5. Wire it in composition

Construct adapters in [`composition-root.ts`](../../../apps/api/src/composition-root.ts) or a module under `apps/api/src/composition/`, and nowhere else. Follow how it handles each example:

- `NotificationSender` can be replaced through `ContainerOverrides`, and defaults to `NoopNotificationSender` when no transport is supplied.
- `RateLimiter` is `NoopRateLimiter` under `NODE_ENV=test` and `createCredentialRateLimiter` otherwise, using Redis when it is configured so that replicas share counters.
- `CaptchaVerifier` has adapters and a contract suite but is not wired into the API yet. A port is not finished until something constructs it, so check this step.

Decide what happens when configuration is missing. A silent fallback to a stub suits local development. For a security control in production, failing at startup is usually safer. The rejected alternative, each use case building its own adapter, hides the choice and makes it impossible to swap in tests.

Export the port and adapters from the package `index.ts`. Other packages must not deep import.

## Reviewer checklist

- [ ] The port is in `application/ports/` and imports no vendor, framework or database types.
- [ ] Failure behavior is documented on the interface, with distinct errors where callers act differently.
- [ ] One contract suite runs against the stub and the real adapter.
- [ ] The contract covers each documented failure, not only success.
- [ ] The stub is clearly named and cannot be selected in production by accident.
- [ ] The real adapter has a timeout, maps vendor errors and logs no secrets.
- [ ] Only composition code constructs adapters, and something actually wires the port.
- [ ] Missing configuration has a deliberate, documented outcome.
- [ ] Shared state works with more than one replica, or the limitation is documented.
- [ ] Exports go through the package `index.ts`.
