import { HardBreak } from "@tiptap/extension-hard-break";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { CommentLink, commentMarked, keepTextAsWritten } from "./commentMarkdown";

const manager = new MarkdownManager({
  marked: commentMarked,
  extensions: [
    StarterKit.configure({ underline: false, hardBreak: false, link: false }),
    HardBreak.extend({ renderMarkdown: () => "\n" }),
    CommentLink,
    TableKit,
  ],
});
keepTextAsWritten(manager);

/** What's saved for text typed into a paragraph. */
const typed = (text: string) => manager.serialize({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
/** What's saved for a comment opened and edited elsewhere. */
const reopened = (markdown: string) => manager.serialize(manager.parse(markdown));

const PLAIN = [
  "<name>.md",
  "snake_case and __dirname",
  "Array<string> & Map<K, V>",
  "a && b || !c",
  "a * b * c",
  "items[0] and [x] done",
  "~/projects and ~/notes",
  "C:\\temp\\new",
  "a ` b",
  "<div>hello</div>",
  "x < y > z",
  "5 > 3",
  "https://example.com/a_b_c?x=1&y=2",
  "www.example.com",
];

describe("comment Markdown", () => {
  it.each(PLAIN)("saves %s as written", (text) => {
    expect(typed(text)).toBe(text);
    expect(reopened(text)).toBe(text);
  });

  it.each([
    ["*literal*", "\\*literal*"],
    ["__init__", "\\_\\_init__"],
    ["~a~", "\\~a~"],
    ["`code`", "\\`code`"],
    ["[a](b)", "\\[a](b)"],
    ["&lt;", "\\&lt;"],
    ["<br>", "\\<br>"],
    ["a\\_b", "a\\\\_b"],
    [">5 items", "\\>5 items"],
    ["```", "\\```"],
    ["***", "\\***"],
    ["[a]: b", "\\[a]: b"],
  ])("escapes %s, which would be formatting", (text, markdown) => {
    const saved = typed(text);
    expect(manager.parse(saved)).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    expect(saved).toBe(markdown);
    expect(reopened(saved)).toBe(saved);
  });

  it.each([
    "**bold_text** and *it* with `a_b <c>` and ~~gone~~",
    "- one_two\n- <three>",
    "- [ ] todo\n- [x] done",
    "> quoted <name>",
    "```ts\nconst a_b: Array<string> = [];\n```",
    "| a_b | <c> |\n| --- | --- |\n| 1<br>2 | x\\|y |",
    "one_two\n<three>",
    "see https://example.com/a_b, then [the_docs](https://example.com/docs)",
    "[a \\[b\\]](https://example.com)",
    "**ends with \\\\** here",
    "\\*`code`*",
    "<b>\n**bold**",
  ])("keeps the formatting of %j", (markdown) => {
    const once = reopened(markdown);
    expect(manager.parse(once)).toEqual(manager.parse(markdown));
    if (!markdown.startsWith("|")) expect(once).toBe(markdown);
    else expect(once.replace(/ +/g, " ").replace(/-+/g, "---").trim()).toBe(markdown);
  });
});
