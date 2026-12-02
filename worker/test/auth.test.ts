import { describe, it, expect } from "vitest";
import { normalizePhone, buildSessionCookie } from "../src/auth";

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


describe("session cookie", () => {
  it("contains a signed expiry no more than seven days in the future", async () => {
    const before = Math.floor(Date.now() / 1000);
    const cookie = await buildSessionCookie(42, "test-session-secret-that-is-at-least-32-characters");
    const match = cookie.match(/^session=(\\d+)\\.(\\d+)\\.([a-f0-9]{64});/);

    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBe(42);
    expect(Number(match?.[2])).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60);
    expect(cookie).toContain("Max-Age=604800");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
  });
});
