import type { AuditRecorder } from "@verixa/audit";
import { LogLevelPolicy, type LogLevel, type LogLevelTarget } from "@verixa/observability";

export interface LogLevelComponents {
  readonly policy: LogLevelPolicy;
  /** The only organization whose role holders may change the level; unset disables the endpoint. */
  readonly operatorOrganizationId: string | undefined;
}

/** Wires the log level policy to the running logger and the audit log. */
export function createLogLevelComponents(options: {
  readonly target: LogLevelTarget;
  readonly baseLevel: LogLevel;
  readonly audit: AuditRecorder;
  readonly operatorOrganizationId: string | undefined;
}): LogLevelComponents {
  return {
    operatorOrganizationId: options.operatorOrganizationId,
    policy: new LogLevelPolicy({
      target: options.target,
      baseLevel: options.baseLevel,
      recorder: {
        record: (change) =>
          options.audit.execute({
            action: change.kind === "overridden" ? "log_level.overridden" : "log_level.reverted",
            actorId: change.actorId,
            metadata: {
              from: change.from,
              to: change.to,
              reason: change.reason,
              ...(change.expiresAt === undefined
                ? {}
                : { expiresAt: change.expiresAt.toISOString() }),
            },
          }),
      },
    }),
  };
}
