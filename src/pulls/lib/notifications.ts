import { githubQuery } from "./api";
import { toActor, type RawActor } from "./bots";

/** Someone commented on a listed pull request, answered one of the viewer's comments, or mentioned them. */
export type News = {
  /** The comment's id: each is told once. */
  id: string;
  kind: "reply" | "mention" | "comment";
  pullId: string;
  author: string;
  repo: string;
  number: number;
  title: string;
  /** The comment's text, shortened, as a notification can show it. */
  excerpt: string;
  url: string;
  createdAt: string;
};

type RawComment = { id: string; author: RawActor; body: string; createdAt: string; url: string; isMinimized: boolean };

export type RawNewsPull = {
  id: string;
  number: number;
  title: string;
  repository: { nameWithOwner: string };
  comments: { nodes: RawComment[] };
  reviews: { nodes: (RawComment & { submittedAt: string | null })[] };
  reviewThreads: { nodes: { comments: { nodes: RawComment[] } }[] };
  /** Listed in Piccolo (in any section), so every comment on it is news, not only answers and mentions. */
  listed?: boolean;
};

const COMMENT = "id author { login __typename } body createdAt url isMinimized";

const NEWS_FIELDS = `
  id number title repository { nameWithOwner }
  comments(last: 30) { nodes { ${COMMENT} } }
  reviews(last: 30) { nodes { ${COMMENT} submittedAt } }
  reviewThreads(last: 30) { nodes { comments(last: 20) { nodes { ${COMMENT} } } } }`;

/**
 * The pull requests that changed since `since`, by id only, open or not: ones that involve the
 * viewer (they opened, are assigned, commented on or are mentioned in them), ones they reviewed,
 * whose code threads `involves` can miss, and ones asking them for a review. Together they hold
 * every pull request Piccolo lists. Pull requests added by hand (`added`, "owner/repo#number") are
 * asked for too, with when they last changed. GitHub allows few searches a minute, so there are
 * no more than these three.
 */
const changedQuery = (since: string, added: string[]) => {
  const search = (q: string) => `search(query: "is:pr ${q} updated:>=${since}", type: ISSUE, first: 30) { nodes { ... on PullRequest { id } } }`;
  // Names and numbers come from GitHub, written as GraphQL strings (which JSON's are).
  const byHand = added.map((key, i) => {
    const [repo, number] = key.split("#");
    const [owner, name] = repo.split("/");
    return `added_${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${Number(number)}) { id updatedAt } }`;
  });
  return `query { ${byHand.join(" ")} involves: ${search("involves:@me")} reviewed: ${search("reviewed-by:@me")} requested: ${search("user-review-requested:@me")} }`;
};

type Changed = { id?: string; updatedAt?: string };
type ChangedResponse = Record<string, { nodes?: Changed[]; pullRequest?: Changed | null } | null>;

/**
 * The pull requests that may hold news since `since`, each once; the ones Piccolo lists (`listed`,
 * by id) or that were added by hand are marked, as every comment on them is news. GitHub prices a query by the most
 * it could return, so asking for every comment of every pull request the searches might find cost
 * dozens of points a minute; first finding which changed, usually none, costs one, and only those
 * are read in full.
 */
export async function fetchNewsPulls(since: string, added: string[] = [], listedIds: Set<string> = new Set()): Promise<RawNewsPull[]> {
  const changed = await githubQuery<ChangedResponse>(changedQuery(since, added));
  const ids = new Set<string>();
  const listed = new Set<string>();
  for (const [alias, result] of Object.entries(changed)) {
    for (const pull of result?.nodes ?? (result?.pullRequest ? [result.pullRequest] : [])) {
      // A search's nodes can be issues, which come back empty; one added by hand may not have changed.
      if (!pull.id || (pull.updatedAt && Date.parse(pull.updatedAt) < Date.parse(since))) continue;
      ids.add(pull.id);
      if (listedIds.has(pull.id) || alias.startsWith("added_")) listed.add(pull.id);
    }
  }
  const pulls: RawNewsPull[] = [];
  const all = [...ids];
  // GitHub reads at most a hundred nodes at once.
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50).map((id) => JSON.stringify(id));
    const data = await githubQuery<{ nodes: (RawNewsPull | null)[] }>(`query { nodes(ids: [${batch.join(", ")}]) { ... on PullRequest { ${NEWS_FIELDS} } } }`);
    for (const pull of data.nodes) if (pull?.id) pulls.push({ ...pull, listed: listed.has(pull.id) });
  }
  return pulls;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text people wrote themselves: without code, quotes of others and hidden markers. */
const ownWords = (body: string) =>
  body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/^>.*$/gm, "");

export const mentions = (body: string, login: string) => new RegExp(`(^|[^\\w/@.-])@${escape(login)}(?![\\w-])`, "i").test(ownWords(body));

function excerptOf(body: string): string {
  const text = ownWords(body)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? `${text.slice(0, 159).trimEnd()}…` : text;
}

/**
 * What's new for `viewer` after `since`: comments by people (not bots, not the viewer) that answer
 * the viewer's, because they follow one in a code thread or come right after one in the
 * conversation, that mention them, or that are on a pull request Piccolo lists. Comments in `told`
 * were told before.
 */
export function findNews(pulls: RawNewsPull[], viewer: string, since: string, told: Set<string> = new Set()): News[] {
  const me = viewer.toLowerCase();
  const news = new Map<string, News>();
  for (const pull of pulls) {
    const add = (c: RawComment, kind: News["kind"]) => {
      const author = toActor(c.author);
      if (!author || author.isBot || author.login.toLowerCase() === me) return;
      if (c.isMinimized || c.createdAt <= since || told.has(c.id) || news.has(c.id)) return;
      news.set(c.id, {
        id: c.id,
        kind,
        pullId: pull.id,
        author: author.login,
        repo: pull.repository.nameWithOwner,
        number: pull.number,
        title: pull.title,
        excerpt: excerptOf(c.body),
        url: c.url,
        createdAt: c.createdAt,
      });
    };
    const byMe = (c: RawComment) => c.author?.login.toLowerCase() === me;
    const isHuman = (c: RawComment) => !!c.author && !toActor(c.author)?.isBot;

    // In a code thread, everyone after the viewer's first comment answers them.
    for (const thread of pull.reviewThreads.nodes) {
      const comments = [...thread.comments.nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const first = comments.findIndex(byMe);
      if (first >= 0) comments.slice(first + 1).forEach((c) => add(c, "reply"));
    }

    // In the conversation, the comment (or review that says something) right after the viewer's answers them.
    const conversation = [
      ...pull.comments.nodes,
      ...pull.reviews.nodes.filter((r) => r.body.trim()).map((r) => ({ ...r, createdAt: r.submittedAt ?? r.createdAt })),
    ]
      .filter(isHuman)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    conversation.forEach((c, i) => {
      if (i > 0 && byMe(conversation[i - 1])) add(c, "reply");
    });

    const everything = [...conversation, ...pull.reviewThreads.nodes.flatMap((t) => t.comments.nodes)];
    for (const c of everything) if (mentions(c.body, viewer)) add(c, "mention");
    if (pull.listed) for (const c of everything) add(c, "comment");
  }
  return [...news.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The notification for one piece of news. */
export function describe(news: News): { title: string; body: string } {
  const verb = news.kind === "reply" ? "replied to you" : news.kind === "mention" ? "mentioned you" : "commented";
  return {
    title: `${news.author} ${verb}`,
    body: [`${news.repo.slice(news.repo.indexOf("/") + 1)}#${news.number} ${news.title}`, news.excerpt].filter(Boolean).join("\n"),
  };
}

const KINDS: [News["kind"], string, string][] = [
  ["reply", "reply", "replies"],
  ["mention", "mention", "mentions"],
  ["comment", "comment", "comments"],
];

/** One notification for a lot of news: "2 replies and 3 comments on GitHub", from whom. */
export function summarize(news: News[]): { title: string; body: string } {
  const counts = KINDS.map(([kind, one, many]) => {
    const n = news.filter((x) => x.kind === kind).length;
    return n ? `${n} ${n === 1 ? one : many}` : "";
  }).filter(Boolean);
  const title = counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}` : counts[0];
  const people = [...new Set(news.map((n) => n.author))];
  return {
    title: `${title} on GitHub`,
    body: `From ${people.slice(0, 3).join(", ")}${people.length > 3 ? ` and ${people.length - 3} more` : ""}`,
  };
}
