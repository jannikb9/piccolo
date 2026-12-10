import { describe, expect, it } from "vitest";
import { commentedLines, linesPatch } from "./hunk";

const hunk = ["@@ -10,6 +10,7 @@ function f() {", " a", " b", "-c", "+C", "+D", " e"].join("\n");

describe("commentedLines", () => {
  it("shows a one-line comment with the lines above it", () => {
    expect(commentedLines(hunk, null, "RIGHT").map((l) => l.text)).toEqual(["c", "C", "D", "e"]);
  });

  it("numbers lines in the old and new file", () => {
    expect(commentedLines(hunk, null, "RIGHT")).toEqual([
      { kind: "del", text: "c", old: 12, new: null },
      { kind: "add", text: "C", old: null, new: 12 },
      { kind: "add", text: "D", old: null, new: 13 },
      { kind: "context", text: "e", old: 13, new: 14 },
    ]);
  });

  it("shows a range from its first line", () => {
    expect(commentedLines(hunk, 11, "RIGHT").map((l) => l.text)).toEqual(["b", "c", "C", "D", "e"]);
    expect(commentedLines(hunk, 12, "LEFT").map((l) => l.text)).toEqual(["c", "C", "D", "e"]);
  });

  it("shows nothing for a hunk it can't read", () => {
    expect(commentedLines("", null, "RIGHT")).toEqual([]);
  });
});

describe("linesPatch", () => {
  it("makes a patch of one hunk from the lines", () => {
    expect(linesPatch("a.ts", commentedLines(hunk, null, "RIGHT"))).toBe(
      ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -12,2 +12,3 @@", "-c", "+C", "+D", " e", ""].join("\n"),
    );
  });
});
