import { ValidationError } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type { ClassifiedField } from "../domain/data-classification.js";
import type { DataSubjectRecord } from "../domain/data-subject-manifest.js";

import { InMemoryClassifiedModelRegistry } from "./classified-model-registry.js";
import { DataSubjectResolutionError, DataSubjectResolver } from "./data-subject-resolver.js";
import type { ClassifiedModelSource } from "./ports/classified-model-source.js";

const restricted = (name: string): ClassifiedField => ({ name, classification: "restricted" });
const internal = (name: string): ClassifiedField => ({ name, classification: "internal" });

class SeededModelSource implements ClassifiedModelSource {
  readonly reads: string[] = [];

  constructor(
    readonly context: string,
    readonly model: string,
    readonly fields: readonly ClassifiedField[],
    private readonly rowsBySubject: ReadonlyMap<string, readonly DataSubjectRecord[]>,
  ) {}

  readBySubjectId(subjectId: string): Promise<readonly DataSubjectRecord[]> {
    this.reads.push(subjectId);
    return Promise.resolve(this.rowsBySubject.get(subjectId) ?? []);
  }
}

function source(
  context: string,
  model: string,
  fields: readonly ClassifiedField[],
  rowsBySubject: Record<string, readonly DataSubjectRecord[]> = {},
): SeededModelSource {
  return new SeededModelSource(context, model, fields, new Map(Object.entries(rowsBySubject)));
}

describe("DataSubjectResolver", () => {
  const subjectId = "usr_42";
  const otherUserId = "usr_99";

  it("aggregates seeded records across every registered bounded context", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    const sources = [
      source("identity", "User", [restricted("email"), internal("status")], {
        [subjectId]: [{ id: "user_42", fields: { email: "ada@example.com", status: "active" } }],
        [otherUserId]: [
          { id: "user_99", fields: { email: "other@example.com", status: "active" } },
        ],
      }),
      source("identity", "OrganizationMembership", [restricted("organizationId")], {
        [subjectId]: [{ id: "member_42", fields: { organizationId: "org_1" } }],
      }),
      source("credentials", "Credential", [restricted("passwordHash")], {
        [subjectId]: [{ id: "cred_42", fields: { passwordHash: "argon2id$hash" } }],
      }),
      source("sessions", "Session", [internal("expiresAt")], {
        [subjectId]: [{ id: "session_42", fields: { expiresAt: "2026-12-31T00:00:00.000Z" } }],
      }),
      source("sessions", "RefreshToken", [restricted("tokenHash")], {
        [subjectId]: [{ id: "refresh_42", fields: { tokenHash: "hash-value" } }],
      }),
      source("verification", "VerificationRequest", [internal("status")], {
        [subjectId]: [{ id: "verification_42", fields: { status: "submitted" } }],
      }),
      source("governance", "ComplianceCase", [restricted("title")], {
        [subjectId]: [{ id: "case_42", fields: { title: "Subject access request" } }],
      }),
      source("audit", "AuditLogEntry", [internal("action"), restricted("actorId")], {
        [subjectId]: [
          { id: "audit_1", fields: { action: "user.login_succeeded", actorId: subjectId } },
          { id: "audit_2", fields: { action: "user.profile_updated", actorId: subjectId } },
        ],
      }),
    ];
    for (const modelSource of sources) {
      registry.register(modelSource);
    }
    const resolver = new DataSubjectResolver(registry);

    const manifest = await resolver.resolve(subjectId);

    expect(manifest).toEqual({
      subjectId,
      contexts: [
        {
          context: "audit",
          models: [
            {
              model: "AuditLogEntry",
              fields: [internal("action"), restricted("actorId")],
              records: [
                { id: "audit_1", fields: { action: "user.login_succeeded", actorId: subjectId } },
                { id: "audit_2", fields: { action: "user.profile_updated", actorId: subjectId } },
              ],
            },
          ],
        },
        {
          context: "credentials",
          models: [
            {
              model: "Credential",
              fields: [restricted("passwordHash")],
              records: [{ id: "cred_42", fields: { passwordHash: "argon2id$hash" } }],
            },
          ],
        },
        {
          context: "governance",
          models: [
            {
              model: "ComplianceCase",
              fields: [restricted("title")],
              records: [{ id: "case_42", fields: { title: "Subject access request" } }],
            },
          ],
        },
        {
          context: "identity",
          models: [
            {
              model: "OrganizationMembership",
              fields: [restricted("organizationId")],
              records: [{ id: "member_42", fields: { organizationId: "org_1" } }],
            },
            {
              model: "User",
              fields: [restricted("email"), internal("status")],
              records: [{ id: "user_42", fields: { email: "ada@example.com", status: "active" } }],
            },
          ],
        },
        {
          context: "sessions",
          models: [
            {
              model: "RefreshToken",
              fields: [restricted("tokenHash")],
              records: [{ id: "refresh_42", fields: { tokenHash: "hash-value" } }],
            },
            {
              model: "Session",
              fields: [internal("expiresAt")],
              records: [{ id: "session_42", fields: { expiresAt: "2026-12-31T00:00:00.000Z" } }],
            },
          ],
        },
        {
          context: "verification",
          models: [
            {
              model: "VerificationRequest",
              fields: [internal("status")],
              records: [{ id: "verification_42", fields: { status: "submitted" } }],
            },
          ],
        },
      ],
    });
    expect(sources.map((entry) => entry.reads)).toEqual(sources.map(() => [subjectId]));
  });

  it("picks up a new context as soon as its classified model is registered", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(source("identity", "User", [restricted("email")]));
    const resolver = new DataSubjectResolver(registry);

    const before = await resolver.resolve(subjectId);
    registry.register(
      source("governance", "ComplianceCase", [restricted("title")], {
        [subjectId]: [{ id: "case_42", fields: { title: "New case" } }],
      }),
    );
    const after = await resolver.resolve(subjectId);

    expect(before.contexts.map((entry) => entry.context)).toEqual(["identity"]);
    expect(after.contexts.map((entry) => entry.context)).toEqual(["governance", "identity"]);
    expect(after.contexts[0]?.models[0]?.records).toEqual([
      { id: "case_42", fields: { title: "New case" } },
    ]);
  });

  it("keeps registered contexts and models visible when the subject has no rows", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(source("credentials", "Credential", [restricted("passwordHash")]));
    const resolver = new DataSubjectResolver(registry);

    const manifest = await resolver.resolve(subjectId);

    expect(manifest.contexts).toEqual([
      {
        context: "credentials",
        models: [{ model: "Credential", fields: [restricted("passwordHash")], records: [] }],
      },
    ]);
  });

  it("fails closed with the context and model when a source cannot be read", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    const failure = new Error("audit store offline");
    let laterSourceRead = false;
    registry.register(source("identity", "User", [restricted("email")]));
    registry.register({
      context: "audit",
      model: "AuditLogEntry",
      fields: [internal("action")],
      readBySubjectId: () => Promise.reject(failure),
    });
    registry.register({
      context: "verification",
      model: "VerificationRequest",
      fields: [internal("status")],
      readBySubjectId: () => {
        laterSourceRead = true;
        return Promise.resolve([]);
      },
    });
    const resolver = new DataSubjectResolver(registry);

    let thrown: unknown;
    try {
      await resolver.resolve(subjectId);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(DataSubjectResolutionError);
    const resolutionError = thrown as DataSubjectResolutionError;
    expect(resolutionError.code).toBe("DATA_SUBJECT_RESOLUTION_FAILED");
    expect(resolutionError.httpStatusHint).toBe(503);
    expect(resolutionError.context).toBe("audit");
    expect(resolutionError.model).toBe("AuditLogEntry");
    expect(resolutionError.cause).toBe(failure);
    expect(laterSourceRead).toBe(false);
  });

  it("rejects an empty subject id before reading any source", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    const identity = source("identity", "User", [restricted("email")]);
    registry.register(identity);
    const resolver = new DataSubjectResolver(registry);

    await expect(resolver.resolve("   ")).rejects.toBeInstanceOf(ValidationError);
    expect(identity.reads).toEqual([]);
  });

  it("returns a recursively frozen read-only snapshot", async () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(
      source("identity", "User", [restricted("email")], {
        [subjectId]: [{ id: "user_42", fields: { email: "ada@example.com" } }],
      }),
    );
    const resolver = new DataSubjectResolver(registry);

    const manifest = await resolver.resolve(subjectId);
    const context = manifest.contexts[0];
    const model = context?.models[0];
    const record = model?.records[0];

    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.contexts)).toBe(true);
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(model)).toBe(true);
    expect(Object.isFrozen(model?.fields)).toBe(true);
    expect(Object.isFrozen(model?.records)).toBe(true);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record?.fields)).toBe(true);
  });
});
