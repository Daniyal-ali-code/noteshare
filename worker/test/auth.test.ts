import { describe, it, expect } from "vitest";
import { normalizePhone } from "../src/auth";

describe("normalizePhone", () => {
  it("strips spaces and dashes, keeps leading +", () => {
    expect(normalizePhone("+92 300 1234567")).toBe("+923001234567");
    expect(normalizePhone("+92-300-1234567")).toBe("+923001234567");
    expect(normalizePhone("(92) 300 1234567")).toBe("923001234567");
  });

  it("keeps digits when no leading +", () => {
    expect(normalizePhone("0300 123 4567")).toBe("03001234567");
  });

  it("returns empty string for empty / non-string input", () => {
    expect(normalizePhone("")).toBe("");
    expect(normalizePhone("   ")).toBe("");
  });
});
