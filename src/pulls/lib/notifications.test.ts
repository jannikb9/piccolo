import { describe, expect, it } from "vitest";
import { findNews, mentions, summarize, type RawNewsPull } from "./notifications";

let n = 0;
const comment = (login: string, createdAt: string, body = "ok", typename = "User") => ({
  id: `c${++n}`,
  author: { login, __typename: typename },
  body,
  createdAt,
  url: `https://github.com/o/r/pull/1#c${n}`,
  isMinimized: false,
});

const pull = (parts: Partial<Pick<RawNewsPull, "comments" | "reviews" | "reviewThreads" | "listed">>): RawNewsPull => ({
  id: "p1",
  number: 1,
  title: "Fix it",
  repository: { nameWithOwner: "o/r" },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  reviewThreads: { nodes: [] },
  ...parts,
});

const SINCE = "2026-01-01T10:00:00Z";

describe("news", () => {
  it("tells answers in a code thread the viewer wrote in, after the last check", () => {
    const thread = [comment("ann", "2026-01-01T09:00:00Z"), comment("me", "2026-01-01T09:10:00Z"), comment("ann", "2026-01-01T09:20:00Z"), comment("bob", "2026-01-01T10:05:00Z")];
    const other = [comment("ann", "2026-01-01T09:00:00Z"), comment("bob", "2026-01-01T10:06:00Z")];
    const news = findNews([pull({ reviewThreads: { nodes: [{ comments: { nodes: thread } }, { comments: { nodes: other } }] } })], "me", SINCE);
    expect(news.map((x) => [x.author, x.kind])).toEqual([["bob", "reply"]]);
  });

  it("tells the comment right after the viewer's in the conversation, not later ones or bots", () => {
    const comments = [
      comment("me", "2026-01-01T10:01:00Z"),
      comment("vercel", "2026-01-01T10:02:00Z", "deployed", "Bot"),
      comment("ann", "2026-01-01T10:03:00Z"),
      comment("bob", "2026-01-01T10:04:00Z"),
    ];
    const news = findNews([pull({ comments: { nodes: comments } })], "me", SINCE);
    expect(news.map((x) => [x.author, x.kind])).toEqual([["ann", "reply"]]);
  });

  it("tells mentions once, and not the ones told before", () => {
    const told = comment("ann", "2026-01-01T10:01:00Z", "@me look");
    const comments = [told, comment("bob", "2026-01-01T10:02:00Z", "cc @Me, thanks"), comment("me", "2026-01-01T10:03:00Z", "@me")];
    const news = findNews([pull({ comments: { nodes: comments } })], "me", SINCE, new Set([told.id]));
    expect(news.map((x) => [x.author, x.kind, x.excerpt])).toEqual([["bob", "mention", "cc @Me, thanks"]]);
  });

  it("tells every comment by a person on a listed pull request, answers and mentions first", () => {
    const comments = [comment("ann", "2026-01-01T09:00:00Z"), comment("me", "2026-01-01T10:01:00Z"), comment("bob", "2026-01-01T10:02:00Z"), comment("cat", "2026-01-01T10:03:00Z", "hi @me")];
    const reviews = [
      { ...comment("dan", "2026-01-01T10:04:00Z", "Looks good"), submittedAt: "2026-01-01T10:04:00Z" },
      { ...comment("eve", "2026-01-01T10:05:00Z", ""), submittedAt: "2026-01-01T10:05:00Z" },
    ];
    const thread = [comment("fay", "2026-01-01T10:06:00Z"), comment("klippy", "2026-01-01T10:07:00Z", "noted", "Bot")];
    const listed = pull({ listed: true, comments: { nodes: comments }, reviews: { nodes: reviews }, reviewThreads: { nodes: [{ comments: { nodes: thread } }] } });
    expect(findNews([listed], "me", SINCE).map((x) => [x.author, x.kind])).toEqual([
      ["bob", "reply"],
      ["cat", "mention"],
      ["dan", "comment"],
      ["fay", "comment"],
    ]);
    // The same pull request, not listed: only what's for the viewer.
    expect(findNews([{ ...listed, listed: false }], "me", SINCE).map((x) => x.author)).toEqual(["bob", "cat"]);
  });

  it("sums a lot of news up in one notification", () => {
    const news = findNews([pull({ listed: true, comments: { nodes: [comment("me", "2026-01-01T10:01:00Z"), comment("ann", "2026-01-01T10:02:00Z"), comment("bob", "2026-01-01T10:03:00Z"), comment("ann", "2026-01-01T10:04:00Z")] } })], "me", SINCE);
    expect(summarize(news)).toEqual({ title: "1 reply and 2 comments on GitHub", body: "From ann, bob" });
  });

  it("finds mentions in people's own words only", () => {
    expect(mentions("thanks @jb!", "jb")).toBe(true);
    expect(mentions("@jb-bot ran", "jb")).toBe(false);
    expect(mentions("mail jb@jb.dev", "jb")).toBe(false);
    expect(mentions("> @jb said so\nagreed", "jb")).toBe(false);
    expect(mentions("run `ping @jb`", "jb")).toBe(false);
  });
});
