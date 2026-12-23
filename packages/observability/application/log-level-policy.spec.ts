import { Result } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import { LogLevelPolicy, MAX_OVERRIDE_SECONDS } from "./log-level-policy.js";
import type { LogLevel, LogLevelChange } from "./ports/log-level.js";

function setup(baseLevel: LogLevel = "info") {
  const target = { level: "silent" };
  const changes: LogLevelChange[] = [];
  const timers: { task: () => void; delayMs: number; cancelled: boolean }[] = [];
  const policy = new LogLevelPolicy({
    target,
    baseLevel,
    recorder: {
      record: (change) => {
        changes.push(change);
        return Promise.resolve();
      },
    },
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    schedule: (task, delayMs) => {
      const timer = { task, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  return { policy, target, changes, timers };
}

describe("LogLevelPolicy", () => {
  it("applies the configured base level to the target", () => {
    expect(setup("warn").target.level).toBe("warn");
  });

  it("raises verbosity until the requested expiry and records it", async () => {
    const { policy, target, changes, timers } = setup();

    const result = await policy.override({ level: "debug", actorId: "usr_1", durationSeconds: 60 });

    expect(Result.isOk(result)).toBe(true);
    expect(target.level).toBe("debug");
    expect(timers[0]?.delayMs).toBe(60_000);
    expect(policy.status().override?.expiresAt.toISOString()).toBe("2026-01-01T00:01:00.000Z");
    expect(changes).toEqual([
      expect.objectContaining({ kind: "overridden", actorId: "usr_1", from: "info", to: "debug" }),
    ]);
  });

  it("reverts when the timer fires and records the expiry", async () => {
    const { policy, target, changes, timers } = setup();
    await policy.override({ level: "trace", actorId: "usr_1" });

    timers[0]?.task();

    expect(target.level).toBe("info");
    expect(policy.status().override).toBeNull();
    expect(changes[1]).toEqual(
      expect.objectContaining({ kind: "reverted", reason: "expired", from: "trace", to: "info" }),
    );
  });

  it("cancels the earlier timer when an override is replaced", async () => {
    const { policy, timers } = setup();
    await policy.override({ level: "debug", actorId: "usr_1" });
    await policy.override({ level: "trace", actorId: "usr_2" });

    expect(timers.map((timer) => timer.cancelled)).toEqual([true, false]);
    expect(policy.status().override?.actorId).toBe("usr_2");
  });

  it("clears early once, and records nothing when there is no override", async () => {
    const { policy, target, changes } = setup();
    await policy.override({ level: "debug", actorId: "usr_1" });

    await policy.clear("usr_2");
    await policy.clear("usr_2");

    expect(target.level).toBe("info");
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual(expect.objectContaining({ reason: "cleared", actorId: "usr_2" }));
  });

  it.each(["info", "warn", "silent"] as const)("refuses %s over an info base", async (level) => {
    const { policy, target, changes } = setup();

    const result = await policy.override({ level, actorId: "usr_1" });

    expect(result).toEqual(Result.err("not-more-verbose"));
    expect(target.level).toBe("info");
    expect(changes).toHaveLength(0);
  });

  it.each([0, 1.5, MAX_OVERRIDE_SECONDS + 1])("refuses a duration of %s", async (seconds) => {
    const { policy } = setup();

    const result = await policy.override({
      level: "debug",
      actorId: "usr_1",
      durationSeconds: seconds,
    });

    expect(result).toEqual(Result.err("invalid-duration"));
  });

  it("uses a real timer by default and drops it on dispose", async () => {
    const target = { level: "info" };
    const policy = new LogLevelPolicy({
      target,
      baseLevel: "info",
      recorder: { record: () => Promise.resolve() },
    });
    await policy.override({ level: "debug", actorId: "usr_1" });

    policy.dispose();

    expect(target.level).toBe("info");
    expect(policy.status().override).toBeNull();
  });
});
