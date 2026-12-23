import { describe, expect, it } from "vitest";

import { layerOf } from "../../scripts/issues/render.mjs";

/** scripts/issues/render.mjs picks a layer from the files an issue touches. */
describe("layerOf", () => {
  it("treats a tests/ path on any line as the tests layer", () => {
    expect(layerOf("tests/ci/example.spec.ts")).toBe("tests");
    expect(layerOf("README.txt\ntests/ci/example.spec.ts")).toBe("tests");
  });

  it("treats an integration path as the tests layer", () => {
    expect(layerOf("packages/foo/integration/bar.ts")).toBe("tests");
  });

  it("does not treat a tests/ segment in the middle of a path as the tests layer", () => {
    expect(layerOf("packages/foo/tests/bar.ts")).toBe("general");
  });
});
