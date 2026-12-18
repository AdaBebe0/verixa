import { ConflictError, ValidationError } from "@verixa/shared-kernel";
import { describe, expect, it } from "vitest";

import type { ClassifiedField } from "../domain/data-classification.js";

import { InMemoryClassifiedModelRegistry } from "./classified-model-registry.js";
import type { ClassifiedModelSource } from "./ports/classified-model-source.js";

const fields: readonly ClassifiedField[] = [
  { name: "email", classification: "restricted" },
  { name: "status", classification: "internal" },
];

function source(overrides: Partial<ClassifiedModelSource> = {}): ClassifiedModelSource {
  return {
    context: "identity",
    model: "User",
    fields,
    readBySubjectId: () => Promise.resolve([]),
    ...overrides,
  };
}

describe("InMemoryClassifiedModelRegistry", () => {
  it("lists registered models in context and model order", () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(source({ context: "sessions", model: "Session" }));
    registry.register(source({ context: "identity", model: "User" }));
    registry.register(source({ context: "identity", model: "OrganizationMembership" }));

    expect(registry.list().map((entry) => `${entry.context}.${entry.model}`)).toEqual([
      "identity.OrganizationMembership",
      "identity.User",
      "sessions.Session",
    ]);
  });

  it("returns a snapshot that cannot mutate the registry's internal list", () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(source());
    const listed = registry.list();

    expect(() => {
      (listed as ClassifiedModelSource[]).pop();
    }).toThrow(TypeError);
    expect(registry.list()).toHaveLength(1);
  });

  it("rejects a duplicate context and model registration", () => {
    const registry = new InMemoryClassifiedModelRegistry();
    registry.register(source());

    expect(() => {
      registry.register(source());
    }).toThrow(ConflictError);
  });

  it.each([
    ["an empty context", { context: "   " }, "context"],
    ["an empty model name", { model: "   " }, "model"],
  ] as const)("rejects %s", (_label, overrides, field) => {
    const registry = new InMemoryClassifiedModelRegistry();

    try {
      registry.register(source(overrides));
      throw new Error("expected registration to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors[field]).toBeDefined();
    }
  });

  it("rejects a model with no classified fields", () => {
    const registry = new InMemoryClassifiedModelRegistry();

    expect(() => {
      registry.register(source({ fields: [] }));
    }).toThrow(ValidationError);
  });

  it.each([
    ["an empty field name", [{ name: "   ", classification: "internal" }], "fields"],
    [
      "a duplicate field name",
      [
        { name: "email", classification: "restricted" },
        { name: "email", classification: "sensitive" },
      ],
      "fields",
    ],
    ["an unknown classification", [{ name: "email", classification: "secret" }], "classification"],
  ] as const)("rejects %s", (_label, invalidFields, field) => {
    const registry = new InMemoryClassifiedModelRegistry();

    try {
      registry.register(source({ fields: invalidFields as readonly ClassifiedField[] }));
      throw new Error("expected registration to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors[field]).toBeDefined();
    }
  });
});
