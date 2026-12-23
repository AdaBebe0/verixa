import { describe, expect, it } from "vitest";

import { base32 } from "./base32.js";

describe("base32", () => {
  it("round-trips bytes through encode and decode", () => {
    const bytes = Buffer.from("12345678901234567890");
    expect(base32.decode(base32.encode(bytes))).toEqual(bytes);
  });

  it("ignores trailing padding and lowercase input", () => {
    expect(base32.decode("MZXW6===")).toEqual(Buffer.from("foo"));
    expect(base32.decode("mzxw6")).toEqual(Buffer.from("foo"));
  });

  it("strips a very long run of padding without slowing down", () => {
    expect(base32.decode(`MZXW6${"=".repeat(50_000)}`)).toEqual(Buffer.from("foo"));
  });
});
