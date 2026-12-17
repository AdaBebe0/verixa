import { BaseDomainEvent, InMemoryEventPublisher } from "@verixa/shared-kernel";
import { describe, expect, it, vi } from "vitest";

import {
  createSlackNotificationPlugin,
  type FetchLike,
} from "../../examples/plugins/slack-notification-channel/index.js";

class TestUserRegisteredEvent extends BaseDomainEvent {
  readonly eventType = "identity.user_registered";
  readonly aggregateType = "User";

  constructor(aggregateId: string) {
    super(aggregateId);
  }
}

describe("Slack notification channel example plugin", () => {
  it("receives the same domain events as built-in channels", async () => {
    const publisher = new InMemoryEventPublisher();
    const builtInEvents: string[] = [];
    publisher.subscribe("identity.user_registered", (event) => {
      builtInEvents.push(event.eventId);
    });

    const deliveredPayloads: Array<{ url: string; body: string }> = [];
    const fetchMock: FetchLike = vi.fn(async (url, init) => {
      deliveredPayloads.push({ url, body: init?.body ?? "" });
      return { ok: true, status: 200, statusText: "OK" };
    });

    const plugin = createSlackNotificationPlugin({
      webhookUrl: "https://hooks.slack.com/services/T000/B000/TEST",
      fetchFn: fetchMock,
    });
    plugin.register(publisher);

    const event = new TestUserRegisteredEvent("user-123");
    await publisher.publish(event);

    expect(builtInEvents).toEqual([event.eventId]);
    expect(deliveredPayloads).toHaveLength(1);
    expect(deliveredPayloads[0]?.url).toBe("https://hooks.slack.com/services/T000/B000/TEST");
    expect(deliveredPayloads[0]?.body).toContain("identity.user_registered");
    expect(deliveredPayloads[0]?.body).toContain("user-123");
  });

  it("removes the channel with no core code changes when disabled", async () => {
    const publisher = new InMemoryEventPublisher();
    const builtInEvents: string[] = [];
    publisher.subscribe("identity.user_registered", (event) => {
      builtInEvents.push(event.eventId);
    });

    const fetchMock: FetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
    }));

    const plugin = createSlackNotificationPlugin({
      webhookUrl: "https://hooks.slack.com/services/T000/B000/TEST",
      enabled: false,
      fetchFn: fetchMock,
    });
    plugin.register(publisher);

    const event = new TestUserRegisteredEvent("user-456");
    await publisher.publish(event);

    expect(builtInEvents).toEqual([event.eventId]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("isolates webhook failures so built-in channels and host process are unaffected", async () => {
    const publisher = new InMemoryEventPublisher();
    const builtInEvents: string[] = [];
    publisher.subscribe("identity.user_registered", (event) => {
      builtInEvents.push(event.eventId);
    });

    const onError = vi.fn();
    const failingFetch: FetchLike = vi.fn(async () => ({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    }));

    const plugin = createSlackNotificationPlugin({
      webhookUrl: "https://hooks.slack.com/services/T000/B000/TEST",
      fetchFn: failingFetch,
      onError,
    });
    plugin.register(publisher);

    const event = new TestUserRegisteredEvent("user-789");
    await expect(publisher.publish(event)).resolves.toBeUndefined();

    expect(builtInEvents).toEqual([event.eventId]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
