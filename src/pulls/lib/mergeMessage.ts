import type { MergeMethod, PullCommit, PullDetail } from "../types";

export type MergeMessage = { title: string; body: string };

/**
 * The commit message GitHub would suggest for merging `pull` with `method`, following the
 * repository's settings, which Piccolo then sends as it is. A rebase writes no commit of its own,
 * so it has none.
 */
export function mergeMessage(
  pull: Pick<PullDetail, "number" | "title" | "body" | "author" | "headOwner" | "headRef" | "commitMessages">,
  commits: PullCommit[],
  method: MergeMethod,
): MergeMessage | null {
  const settings = pull.commitMessages;
  // Merging the base in to update the branch isn't the pull request's work: GitHub leaves it out.
  commits = commits.filter((c) => !c.merge);
  const description = pull.body.replace(/\r\n/g, "\n").trim();
  if (method === "REBASE") return null;
  if (method === "MERGE")
    return {
      title: settings.mergeTitle === "PR_TITLE" ? `${pull.title} (#${pull.number})` : `Merge pull request #${pull.number} from ${pull.headOwner}/${pull.headRef}`,
      body: settings.mergeBody === "PR_TITLE" ? pull.title : settings.mergeBody === "PR_BODY" ? description : "",
    };
  const only = commits.length === 1 ? commits[0] : null;
  const title = `${settings.squashTitle === "COMMIT_OR_PR_TITLE" && only ? only.headline : pull.title} (#${pull.number})`;
  let body =
    settings.squashBody === "PR_BODY"
      ? description
      : settings.squashBody === "BLANK"
        ? ""
        : // With the one commit's title as the title, its body is the rest: GitHub lists commits only when there are several.
          only && settings.squashTitle === "COMMIT_OR_PR_TITLE"
          ? only.body
          : commits.map((c) => `* ${c.headline}${c.body ? `\n\n${c.body}` : ""}`).join("\n\n");
  // The squashed commit is the author's; whoever else wrote commits is credited as a co-author.
  const others = [...new Set(commits.filter((c) => c.signature && c.author?.login !== pull.author?.login).map((c) => c.signature!))];
  const credits = others.filter((s) => !body.includes(s)).map((s) => `Co-authored-by: ${s}`);
  if (credits.length > 0) body = [body, "---------", credits.join("\n")].filter(Boolean).join("\n\n");
  return { title, body: body.trim() };
}
