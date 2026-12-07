import { describe, expect, it } from "vitest";
import type { DiffFile } from "../types";
import { deferReason, fileTree, previousVersion, toFileDiff, treeOrder } from "./diff";
import { parsePullQuery } from "./pullQuery";

const file = (path: string, changes: Partial<DiffFile> = {}): DiffFile => ({
  path,
  previousPath: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-a\n+b",
  ...changes,
});

describe("toFileDiff", () => {
  it("names the file, so the highlighter knows its language, and keeps every line", () => {
    const diff = toFileDiff(file("src/lib/a.ts", { patch: "@@ -10,3 +10,4 @@ function f() {\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n \n\\ No newline at end of file" }))!;
    expect(diff.name).toBe("src/lib/a.ts");
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({ additionStart: 10, deletionStart: 10, additionLines: 2, deletionLines: 1 });
  });

  it("says what happened to the file", () => {
    expect(toFileDiff(file("new.ts", { status: "added", patch: "@@ -0,0 +1 @@\n+x" }))!.type).toBe("new");
    expect(toFileDiff(file("old.ts", { status: "removed", patch: "@@ -1 +0,0 @@\n-x" }))!.type).toBe("deleted");
    const moved = toFileDiff(file("b/moved.ts", { status: "renamed", previousPath: "a/moved.ts" }))!;
    expect([moved.prevName, moved.name, moved.type]).toEqual(["a/moved.ts", "b/moved.ts", "rename-changed"]);
    expect(toFileDiff(file("image.png", { patch: null }))).toBeNull();
  });
});

describe("previousVersion", () => {
  const lines = (n: number, change: (i: number) => string | null = (i) => `line ${i}`) =>
    Array.from({ length: n }, (_, i) => change(i + 1)).filter((l): l is string => l !== null);

  it("runs the patch backwards, keeping what's between hunks", () => {
    const before = lines(30).join("\n") + "\n";
    const after = lines(30, (i) => (i === 3 ? null : i === 20 ? "line twenty" : `line ${i}`)).join("\n") + "\nline 31\n";
    const patch = [
      "@@ -1,6 +1,5 @@",
      " line 1",
      " line 2",
      "-line 3",
      " line 4",
      " line 5",
      " line 6",
      "@@ -17,7 +16,7 @@",
      " line 17",
      " line 18",
      " line 19",
      "-line 20",
      "+line twenty",
      " line 21",
      " line 22",
      " line 23",
      "@@ -28,3 +27,4 @@",
      " line 28",
      " line 29",
      " line 30",
      "+line 31",
    ].join("\n");
    expect(previousVersion(after, patch)).toBe(before);
  });

  it("keeps a missing newline at the end on the side that misses it", () => {
    expect(previousVersion("a\nb\n", "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b")).toBe("a\nb");
    expect(previousVersion("a\nc", "@@ -1,2 +1,2 @@\n a\n-b\n+c\n\\ No newline at end of file")).toBe("a\nb\n");
  });

  it("refuses a file the patch doesn't fit", () => {
    expect(() => previousVersion("x\ny\n", "@@ -1,2 +1,2 @@\n a\n-b\n+c")).toThrow(/doesn't match/);
  });
});

describe("fileTree", () => {
  it("lists folders first and names a folder holding only a folder for both", () => {
    const tree = fileTree([file("src/lib/b.ts"), file("README.md"), file("src/lib/a.ts"), file("src/main.ts"), file("docs/x/y/z.md")]);
    const names = (nodes: ReturnType<typeof fileTree>): unknown[] => nodes.map((n) => (n.file ? n.name : [n.name, names(n.children)]));
    expect(names(tree)).toEqual([["docs/x/y", ["z.md"]], ["src", [["lib", ["a.ts", "b.ts"]], "main.ts"]], "README.md"]);
    expect(treeOrder(tree).map((f) => f.path)).toEqual(["docs/x/y/z.md", "src/lib/a.ts", "src/lib/b.ts", "src/main.ts", "README.md"]);
  });
});

describe("deferReason", () => {
  it("holds back deleted files, lock files and large diffs", () => {
    expect(deferReason(file("a.ts"))).toBeNull();
    expect(deferReason(file("a.ts", { status: "removed" }))).toMatch(/deleted/);
    expect(deferReason(file("apps/web/pnpm-lock.yaml"))).toMatch(/Lock/);
    expect(deferReason(file("a.ts", { additions: 300, deletions: 200 }))).toMatch(/500/);
    expect(deferReason(file("a.png", { patch: null, status: "removed" }))).toBeNull();
  });
});

describe("parsePullQuery", () => {
  it("reads links, repositories with numbers, bare numbers and titles", () => {
    expect(parsePullQuery("https://github.com/getcircuit/web-apps/pull/4327/files")).toEqual({ kind: "exact", repo: "getcircuit/web-apps", number: 4327 });
    expect(parsePullQuery("getcircuit/web-apps#4327")).toEqual({ kind: "exact", repo: "getcircuit/web-apps", number: 4327 });
    expect(parsePullQuery("getcircuit/web-apps 4327")).toEqual({ kind: "exact", repo: "getcircuit/web-apps", number: 4327 });
    expect(parsePullQuery(" web-apps 4327 ")).toEqual({ kind: "repo", name: "web-apps", number: 4327 });
    expect(parsePullQuery("web-apps#4327")).toEqual({ kind: "repo", name: "web-apps", number: 4327 });
    expect(parsePullQuery("#4327")).toEqual({ kind: "number", number: 4327 });
    expect(parsePullQuery("fix the login page")).toEqual({ kind: "text", text: "fix the login page" });
    expect(parsePullQuery("  ")).toBeNull();
  });
});
