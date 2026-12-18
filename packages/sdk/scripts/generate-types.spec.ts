import { describe, expect, it } from "vitest";

import { generateTypes, schemaToType } from "./generate-types.js";

const fixture = {
  openapi: "3.1.0",
  info: { title: "Fixture", version: "1" },
  paths: {
    "/widgets/{id}": {
      get: {
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Widget" } },
            },
          },
          "404": { $ref: "#/components/responses/NotFound" },
        },
      },
      post: {
        requestBody: {
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/WidgetCreate" } },
          },
        },
        responses: { "201": { description: "created" } },
      },
    },
  },
  components: {
    responses: {
      NotFound: {
        description: "missing",
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
        },
      },
    },
    schemas: {
      Widget: {
        type: "object",
        required: ["id", "state"],
        properties: {
          id: { type: "string" },
          state: { type: "string", enum: ["open", "closed"] },
          assigneeId: { type: ["string", "null"] },
          tags: { type: "array", items: { type: "string" } },
        },
      },
      WidgetCreate: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string" } },
      },
      ErrorResponse: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string", const: "not_found" } },
      },
    },
  },
};

describe("generateTypes", () => {
  it("emits sorted schema types and operation shapes", () => {
    const output = generateTypes(fixture);
    expect(output).toContain('export type ErrorResponse = {\n  readonly error: "not_found";\n};');
    expect(output).toContain('readonly state: "open" | "closed";');
    expect(output).toContain("readonly assigneeId?: string | null;");
    expect(output).toContain("readonly tags?: string[];");
    expect(output).toContain("readonly getWidgetsId: {");
    expect(output).toContain('readonly "404": ErrorResponse;');
    expect(output).toContain("readonly request: WidgetCreate;");
    // Sorted schema order, independent of fixture insertion order.
    expect(output.indexOf("ErrorResponse")).toBeLessThan(output.indexOf("Widget ="));
    expect(output.indexOf("Widget =")).toBeLessThan(output.indexOf("WidgetCreate"));
  });

  it("is deterministic for the same document", () => {
    expect(generateTypes(fixture)).toBe(generateTypes(structuredClone(fixture)));
  });

  it("changes when the contract changes, which is what the drift check relies on", () => {
    const changed = structuredClone(fixture);
    changed.components.schemas.Widget.properties.state.enum = ["open"];
    expect(generateTypes(changed)).not.toBe(generateTypes(fixture));
  });
});

describe("schemaToType", () => {
  it("maps unknown shapes to unknown, never any", () => {
    expect(schemaToType(undefined)).toBe("unknown");
    expect(schemaToType({ $ref: "#/components/parameters/X" })).toBe("unknown");
    expect(schemaToType({ type: "object", additionalProperties: { type: "integer" } })).toBe(
      "Record<string, number>",
    );
  });
});
