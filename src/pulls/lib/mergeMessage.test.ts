import { describe, expect, it } from "vitest";
import type { PullCommit } from "../types";
import { mergeMessage } from "./mergeMessage";

const pull = {
  number: 6251,
  title: "Skip attempted stops when bulk deleting",
  body: "Attempted stops stay.\r\n\r\nThe rest go.",
  author: { login: "ada", avatarUrl: null, isBot: false },
  headOwner: "getcircuit",
  headRef: "skip-attempted",
  commitMessages: { squashTitle: "COMMIT_OR_PR_TITLE", squashBody: "COMMIT_MESSAGES", mergeTitle: "MERGE_MESSAGE", mergeBody: "PR_TITLE" } as const,
};

const commit = (headline: string, body = "", login = "ada", signature: string | null = `${login} <${login}@example.com>`): PullCommit => ({
  oid: headline,
  headline,
  body,
  author: { login, avatarUrl: null, isBot: false },
  signature,
  merge: false,
  date: "",
  additions: 0,
  deletions: 0,
});

describe("mergeMessage", () => {
  it("squashes one commit under its own title, with its body", () => {
    expect(mergeMessage(pull, [commit("Skip attempted stops", "They have a history.")], "SQUASH")).toEqual({
      title: "Skip attempted stops (#6251)",
      body: "They have a history.",
    });
  });

  it("squashes several commits under the pull request's title, listing them", () => {
    expect(mergeMessage(pull, [commit("First", "Why."), commit("Second")], "SQUASH")).toEqual({
      title: "Skip attempted stops when bulk deleting (#6251)",
      body: "* First\n\nWhy.\n\n* Second",
    });
  });

  it("leaves out the base merged into the branch", () => {
    const update = { ...commit("Merge branch 'main' into skip-attempted"), merge: true };
    expect(mergeMessage(pull, [commit("First"), update, commit("Second"), update], "SQUASH")?.body).toBe("* First\n\n* Second");
    expect(mergeMessage(pull, [commit("Only", "Why."), update], "SQUASH")).toEqual({ title: "Only (#6251)", body: "Why." });
  });

  it("credits other authors as co-authors, once", () => {
    const commits = [commit("First"), commit("Second", "", "bea"), commit("Third", "", "bea"), commit("Fourth", "", "cy", null)];
    expect(mergeMessage(pull, commits, "SQUASH")?.body).toBe("* First\n\n* Second\n\n* Third\n\n* Fourth\n\n---------\n\nCo-authored-by: bea <bea@example.com>");
  });

  it("follows the repository's other settings", () => {
    const settings = { ...pull.commitMessages, squashTitle: "PR_TITLE", squashBody: "PR_BODY" } as const;
    expect(mergeMessage({ ...pull, commitMessages: settings }, [commit("Only")], "SQUASH")).toEqual({
      title: "Skip attempted stops when bulk deleting (#6251)",
      body: "Attempted stops stay.\n\nThe rest go.",
    });
    expect(mergeMessage(pull, [commit("Only")], "MERGE")).toEqual({
      title: "Merge pull request #6251 from getcircuit/skip-attempted",
      body: "Skip attempted stops when bulk deleting",
    });
    expect(mergeMessage(pull, [commit("Only")], "REBASE")).toBeNull();
  });
});
