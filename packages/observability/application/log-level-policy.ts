import { Result } from "@verixa/shared-kernel";

import {
  LOG_LEVELS,
  type LogLevel,
  type LogLevelChangeRecorder,
  type LogLevelTarget,
} from "./ports/log-level.js";

export const DEFAULT_OVERRIDE_SECONDS = 15 * 60;
export const MAX_OVERRIDE_SECONDS = 60 * 60;

export interface LogLevelStatus {
  readonly baseLevel: LogLevel;
  readonly effectiveLevel: LogLevel;
  readonly override: { readonly expiresAt: Date; readonly actorId: string } | null;
}

export interface LogLevelOverrideRequest {
  readonly level: LogLevel;
  readonly actorId: string;
  readonly durationSeconds?: number | undefined;
}

export type LogLevelRejection = "not-more-verbose" | "invalid-duration";

export interface LogLevelPolicyOptions {
  readonly target: LogLevelTarget;
  /** The level from validated config, restored when an override ends. */
  readonly baseLevel: LogLevel;
  readonly recorder: LogLevelChangeRecorder;
  readonly now?: () => Date;
  /** Runs `task` after `delayMs` and returns a canceller. */
  readonly schedule?: (task: () => void, delayMs: number) => () => void;
}

function scheduleWithTimer(task: () => void, delayMs: number): () => void {
  const timer = setTimeout(task, delayMs);
  // A pending revert must not keep a shutting-down process alive.
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
}

interface ActiveOverride {
  readonly level: LogLevel;
  readonly actorId: string;
  readonly expiresAt: Date;
  readonly cancel: () => void;
}

/**
 * Owns the effective log level: the configured base, or a temporary, more verbose override that
 * reverts by itself. State is per process.
 */
export class LogLevelPolicy {
  private active: ActiveOverride | undefined;
  private readonly now: () => Date;
  private readonly schedule: (task: () => void, delayMs: number) => () => void;

  constructor(private readonly options: LogLevelPolicyOptions) {
    this.now = options.now ?? (() => new Date());
    this.schedule = options.schedule ?? scheduleWithTimer;
    options.target.level = options.baseLevel;
  }

  status(): LogLevelStatus {
    return {
      baseLevel: this.options.baseLevel,
      effectiveLevel: this.active?.level ?? this.options.baseLevel,
      override:
        this.active === undefined
          ? null
          : { expiresAt: this.active.expiresAt, actorId: this.active.actorId },
    };
  }

  async override(
    request: LogLevelOverrideRequest,
  ): Promise<Result<LogLevelStatus, LogLevelRejection>> {
    const seconds = request.durationSeconds ?? DEFAULT_OVERRIDE_SECONDS;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_OVERRIDE_SECONDS) {
      return Result.err("invalid-duration");
    }
    // LOG_LEVELS is ordered most verbose first. Overrides may only add detail: a way to quieten
    // logging would be a way to hide activity.
    if (LOG_LEVELS.indexOf(request.level) >= LOG_LEVELS.indexOf(this.options.baseLevel)) {
      return Result.err("not-more-verbose");
    }

    const from = this.status().effectiveLevel;
    const expiresAt = new Date(this.now().getTime() + seconds * 1000);
    this.active?.cancel();
    this.active = {
      level: request.level,
      actorId: request.actorId,
      expiresAt,
      cancel: this.schedule(() => {
        void this.revert(request.actorId, "expired");
      }, seconds * 1000),
    };
    this.options.target.level = request.level;
    const status = this.status();

    await this.options.recorder.record({
      kind: "overridden",
      actorId: request.actorId,
      from,
      to: request.level,
      reason: "requested",
      expiresAt,
    });
    return Result.ok(status);
  }

  /** Ends the override early. Does nothing when there is none. */
  async clear(actorId: string): Promise<LogLevelStatus> {
    await this.revert(actorId, "cleared");
    return this.status();
  }

  /** Cancels the pending revert on shutdown. */
  dispose(): void {
    this.active?.cancel();
    this.active = undefined;
    this.options.target.level = this.options.baseLevel;
  }

  private async revert(actorId: string, reason: "cleared" | "expired"): Promise<void> {
    const ended = this.active;
    if (ended === undefined) return;

    ended.cancel();
    this.active = undefined;
    this.options.target.level = this.options.baseLevel;

    await this.options.recorder.record({
      kind: "reverted",
      actorId,
      from: ended.level,
      to: this.options.baseLevel,
      reason,
    });
  }
}
