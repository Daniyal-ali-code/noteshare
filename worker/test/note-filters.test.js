import { describe, it, expect } from "vitest";
import { parseNoteFilters } from "../src/courses";

describe("note list filters", () => {
  it("supports a search query and file type together", () => {
    expect(parseNoteFilters(new URLSearchParams("q=operating%20systems&file_type=pdf&week=3"))).toEqual({
      week: 3,
      query: "operating systems",
      fileType: "pdf",
    });
  });

  it("keeps existing unfiltered requests valid", () => {
    expect(parseNoteFilters(new URLSearchParams())).toEqual({
      week: null,
      query: "",
      fileType: "",
    });
  });

  it("rejects invalid week values", () => {
    expect(parseNoteFilters(new URLSearchParams("week=1.5")).error).toBe("Invalid week");
    expect(parseNoteFilters(new URLSearchParams("week=100")).error).toBe("Invalid week");
  });

  it("rejects unsupported file types", () => {
    expect(parseNoteFilters(new URLSearchParams("file_type=exe")).error).toBe("Invalid file_type");
  });

  it("bounds search input", () => {
    const query = "a".repeat(101);
    expect(parseNoteFilters(new URLSearchParams({ q: query })).error).toContain("100 characters");
  });
});
