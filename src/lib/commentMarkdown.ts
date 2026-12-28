import { Link } from "@tiptap/extension-link";
import { Markdown, type MarkdownManager } from "@tiptap/markdown";
import { Marked, type marked as MarkedInstance } from "marked";

/**
 * How the comment field reads and writes Markdown. Agents read a comment's source word for word,
 * so text is saved as it was written: `snake_case` and `<name>.md` stay just that, where TipTap
 * would save `snake\_case` and `&lt;name&gt;.md`. Only what would turn into formatting once
 * posted gets a backslash.
 */

/** GitHub-flavored, with HTML left as the text it is, as in a posted comment; only `<br>` is a line break. */
export const commentMarked = new Marked({
  gfm: true,
  breaks: true,
  tokenizer: {
    // The field has no checkboxes, so a task's `[ ]` is text rather than dropped.
    list() {
      this.rules = { ...this.rules, other: { ...this.rules.other, listIsTask: /(?!)/ } };
      return false;
    },
    html: () => undefined,
    tag(src) {
      const raw = src.match(/^<br\s*\/?>/i)?.[0];
      // Marked's types only know HTML here, but any inline token will do.
      return raw ? ({ type: "br", raw } as never) : undefined;
    },
  },
}) as unknown as typeof MarkedInstance;

const inlineTokens = (text: string) => new commentMarked.Lexer(commentMarked.defaults).inlineTokens(text);

/** The start of a line that would make it a quote, a code block, a list, a separator or a link's definition. */
const BLOCK_START = /^ {0,3}(?=>|```|~~~|\*(?:\s|$)|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$|\[[^\]\n]+\]:)/gm;

/** A character written as HTML's code for it: `&lt;`, `&#39;`. */
const ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i;

/** Where `text` needs a backslash to be read as the text it is, in order. */
function escapesIn(text: string): number[] {
  const escapes = new Set<number>();
  for (const match of text.matchAll(BLOCK_START)) escapes.add(match.index + match[0].length);

  /** The text with its escapes, and where `offset` in that is in the text. */
  const escaped = () => insertEscapes(text, 0, text.length, [...escapes]);
  const original = (offset: number) => {
    let at = offset;
    for (const escape of [...escapes].sort((a, b) => a - b)) if (escape < at) at--;
    return at;
  };

  // Escaping one thing changes how the rest reads, so it's read again after each.
  for (;;) {
    let offset = 0;
    let found = -1;
    for (const token of inlineTokens(escaped())) {
      const start = original(offset);
      offset += token.raw.length;
      if (token.type === "text") {
        const entity = token.raw.search(ENTITY);
        if (entity < 0) continue;
        found = start + entity;
      } else if (token.type === "escape") {
        if (escapes.has(start)) continue;
        found = start;
      } else if (token.type === "link" && token.text === token.raw) {
        // A bare address: a link that is its own text.
        continue;
      } else if (token.type === "br" && /^\s+$/.test(token.raw)) {
        continue;
      } else {
        found = start;
      }
      break;
    }
    if (found < 0 || escapes.has(found)) return [...escapes].sort((a, b) => a - b);
    escapes.add(found);
  }
}

/** `text` from `from` to `to`, with a backslash before each of the `escapes`. */
function insertEscapes(text: string, from: number, to: number, escapes: number[]): string {
  let result = "";
  for (let i = from; i < to; i++) result += escapes.includes(i) ? `\\${text[i]}` : text[i];
  return result;
}

type Node = { type?: string; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[] };

const hasMark = (node: Node, type: string) => !!node.marks?.some((mark) => mark.type === type);

/** Whether a link's address alone reads as that link, without `[text](address)`. */
const isBareLink = (text: string, href: unknown) => {
  const [token, ...rest] = inlineTokens(text);
  return rest.length === 0 && token?.type === "link" && token.raw === text && token.href === href;
};

/** The Markdown for a piece of text in a paragraph, read together with what's around it. */
function textMarkdown(text: string, node: Node, parent?: Node): string {
  if (parent?.type === "codeBlock" || hasMark(node, "code")) return text;
  const siblings = parent?.content?.includes(node) ? parent.content : [node];
  let line = "";
  let from = 0;
  for (const sibling of siblings) {
    if (sibling === node) from = line.length;
    if (sibling.type === "hardBreak") line += "\n";
    else if (sibling.type !== "text" || hasMark(sibling, "code")) line += "x".repeat(sibling.text?.length || 1);
    else line += sibling.text ?? "";
  }

  let markdown = insertEscapes(line, from, from + text.length, escapesIn(line));
  const link = node.marks?.find((mark) => mark.type === "link");
  // Brackets would end a link's text early.
  if (link && !isBareLink(text, link.attrs?.href)) markdown = markdown.replace(/\\?([[\]])/g, "\\$1");
  // A backslash at the end would escape what follows: a line break or the end of bold text.
  const backslashes = markdown.match(/\\+$/)?.[0].length ?? 0;
  if (backslashes % 2 === 1 && (node.marks?.length || siblings[siblings.length - 1] !== node)) markdown += "\\";
  return markdown;
}

/** Has TipTap save text as `textMarkdown` does. It has no option for this. */
export function keepTextAsWritten(manager: MarkdownManager) {
  manager["encodeTextForMarkdown"] = textMarkdown;
}

export const CommentMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event);
    keepTextAsWritten(this.storage.manager);
  },
}).configure({ marked: commentMarked });

/** Links; an address on its own is saved as that, not as `[address](address)`. */
export const CommentLink = Link.extend({
  renderMarkdown: (node, helpers, context) => {
    const text = helpers.renderChildren(node.content ?? []);
    const { href = "", title } = node.attrs ?? {};
    if (!title && isBareLink(context.meta?.markText ?? text, href)) return text;
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
}).configure({ openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" });
