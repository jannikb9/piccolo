import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import type { DiffFile } from "../types";

/** FNV-1a: a cheap fingerprint, so the highlighter reuses its work for a patch it has seen. */
function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * The patch of one file as git writes it. GitHub sends only the hunks; the headers name the file,
 * which picks the language to highlight, and say whether it's new, deleted or renamed.
 */
export function gitPatch(file: DiffFile): string {
  const from = file.previousPath ?? file.path;
  const header = [`diff --git a/${from} b/${file.path}`];
  if (file.status === "added") header.push("new file mode 100644");
  if (file.status === "removed") header.push("deleted file mode 100644");
  if (from !== file.path) header.push("similarity index 90%", `rename from ${from}`, `rename to ${file.path}`);
  header.push(file.status === "added" ? "--- /dev/null" : `--- a/${from}`, file.status === "removed" ? "+++ /dev/null" : `+++ b/${file.path}`);
  return `${header.join("\n")}\n${file.patch ?? ""}\n`;
}

/** A file's diff as the highlighter takes it; null without a patch (binary, or too large for GitHub). */
export function toFileDiff(file: DiffFile): FileDiffMetadata | null {
  if (!file.patch) return null;
  const patch = gitPatch(file);
  return parsePatchFiles(patch, `patch-${hashString(patch)}`)[0]?.files[0] ?? null;
}

/** A folder or a file of the tree of changed files. A folder with only one folder in it is named for both: "src/lib". */
export type TreeNode = { name: string; path: string; file: DiffFile | null; children: TreeNode[] };

export function fileTree(files: DiffFile[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", file: null, children: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let node = root;
    parts.slice(0, -1).forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => !c.file && c.path === path);
      if (!child) node.children.push((child = { name: part, path, file: null, children: [] }));
      node = child;
    });
    node.children.push({ name: parts.at(-1)!, path: file.path, file, children: [] });
  }
  const tidy = (node: TreeNode): TreeNode => {
    let children = node.children.map(tidy);
    // Folders first, then by name, like GitHub.
    children = children.sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name));
    if (!node.file && node.path && children.length === 1 && !children[0].file) {
      const only = children[0];
      return { ...only, name: `${node.name}/${only.name}` };
    }
    return { ...node, children };
  };
  return tidy(root).children;
}

/** The files in the tree's order, which the diffs follow. */
export function treeOrder(nodes: TreeNode[]): DiffFile[] {
  return nodes.flatMap((n) => (n.file ? [n.file] : treeOrder(n.children)));
}

const LOCKFILE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock|Podfile\.lock|go\.sum)$/;

/** More changed lines than this aren't shown until asked for. */
export const LARGE_DIFF = 400;

/** Why a file's diff isn't shown until asked for, like GitHub: deleted, generated or large. Null to show it. */
export function deferReason(file: DiffFile): string | null {
  if (!file.patch) return null;
  if (file.status === "removed") return "This file was deleted.";
  if (LOCKFILE.test(file.path)) return "Lock files aren't shown by default.";
  const changed = file.additions + file.deletions;
  if (changed > LARGE_DIFF) return `Large diffs aren't shown by default: ${changed.toLocaleString()} changed lines.`;
  return null;
}

/**
 * The file before the change, from the file after it and its patch: the patch run backwards. Its
 * hunks are all of the change, so the lines between them are the same in both. Throws when the
 * file doesn't match the patch (another version of it).
 */
export function previousVersion(contents: string, patch: string): string {
  const after = contents.split("\n");
  // A last line ending in "\n" leaves an empty string after it, which isn't a line.
  const afterEndsInNewline = after.at(-1) === "";
  if (afterEndsInNewline) after.pop();
  const before: string[] = [];
  let next = 0;
  let last: string | null = null;
  // "\ No newline at end of file" after a line that's in the old version (deleted or unchanged).
  let beforeLacksNewline = false;
  let afterLacksNewline = false;
  const expect = (text: string) => {
    if (after[next] !== text) throw new Error(`The file doesn't match its diff at line ${next + 1}`);
    next++;
  };
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      // An empty new side ("+0,0") starts nowhere: everything before it is kept.
      const start = hunk[2] === "0" ? Number(hunk[1]) : Number(hunk[1]) - 1;
      while (next < start) before.push(after[next++]);
    } else if (line.startsWith("\\")) {
      if (last === "-" || last === " ") beforeLacksNewline = true;
      if (last === "+" || last === " ") afterLacksNewline = true;
    } else if (line.startsWith("-")) before.push(line.slice(1));
    else if (line.startsWith("+")) expect(line.slice(1));
    else if (line.startsWith(" ")) {
      expect(line.slice(1));
      before.push(line.slice(1));
    }
    if (line && !line.startsWith("\\")) last = line[0];
  }
  while (next < after.length) before.push(after[next++]);
  // Without a marker for the old side, it ended like the new one, unless only the new one lacks the newline.
  const endsInNewline = beforeLacksNewline ? false : afterLacksNewline ? true : afterEndsInNewline;
  return before.join("\n") + (endsInNewline && before.length > 0 ? "\n" : "");
}
