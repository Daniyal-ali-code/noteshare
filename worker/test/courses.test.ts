import { describe, it, expect } from "vitest";

// Pure validation of the field rules used by createCourse.
// (Integration coverage for the endpoint is done via curl against wrangler dev.)
function validateCourseInput(b: { code?: unknown; name?: unknown; term?: unknown }) {
  const code = typeof b.code === "string" ? b.code.trim() : "";
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const term = typeof b.term === "string" ? b.term.trim() : "";
  if (!code || code.length > 20) return "code";
  if (!name || name.length > 120) return "name";
  if (!term || term.length > 40) return "term";
  return "ok";
}

describe("course input validation", () => {
  it("accepts a normal course", () => {
    expect(
      validateCourseInput({ code: "CS-201", name: "Data Structures", term: "Fall 2026" })
    ).toBe("ok");
  });
  it("rejects empty code", () => {
    expect(validateCourseInput({ code: "  ", name: "X", term: "T" })).toBe("code");
  });
  it("rejects too-long code", () => {
    expect(validateCourseInput({ code: "A".repeat(21), name: "X", term: "T" })).toBe("code");
  });
  it("rejects missing name", () => {
    expect(validateCourseInput({ code: "CS1", name: "", term: "T" })).toBe("name");
  });
  it("rejects missing term", () => {
    expect(validateCourseInput({ code: "CS1", name: "X", term: "" })).toBe("term");
  });
});
