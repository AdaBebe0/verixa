export const LOG_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The running logger whose threshold can be changed. A pino logger satisfies this. */
export interface LogLevelTarget {
  level: string;
}

export interface LogLevelChange {
  readonly kind: "overridden" | "reverted";
  /** Who set the override; for an expiry, the operator whose override lapsed. */
  readonly actorId: string;
  readonly from: LogLevel;
  readonly to: LogLevel;
  readonly reason: "requested" | "cleared" | "expired";
  readonly expiresAt?: Date;
}

export interface LogLevelChangeRecorder {
  record(change: LogLevelChange): Promise<unknown>;
}
