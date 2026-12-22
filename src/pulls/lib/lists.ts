import type { PullLists, PullSummary } from "../types";
import { repoName } from "./utils";

type ListKey = keyof Omit<PullLists, "viewer">;

/** The lists in the order they're shown, and navigated with the keyboard. */
export const SECTIONS = [
  { key: "mine", title: "My pull requests" },
  { key: "involved", title: "My reviews" },
  { key: "added", title: "Added" },
  { key: "prototypes", title: "Prototypes" },
  { key: "merged", title: "Merged" },
] as const satisfies { key: Exclude<ListKey, "reviewRequested"> | "prototypes"; title: string }[];

/** How far back the Merged section goes. */
export type MergedRange = "today" | "week";

/** When the Merged section's `range` starts: today's midnight, or the one seven days before. */
export function mergedSince(range: MergedRange, now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (range === "week" ? 7 : 0)).getTime();
}

/** What each section is sorted by: the last change or the opening, latest first, or the repository's name. */
export type PullSort = "updated" | "created" | "repo";

/** The orders to choose from, as the sidebar's menu lists them. */
export const SORTS: { key: PullSort; title: string }[] = [
  { key: "updated", title: "Last updated" },
  { key: "created", title: "Created" },
  { key: "repo", title: "Repository" },
];

/** What sorting looks at, of a local pull request or one on GitHub; times in epoch ms. */
type SortFields = { repo: string; created: number; updated: number };

/** A copy of `items` in the order `sort` names; a repository's own are last updated first. */
export function sortPulls<T>(items: T[], sort: PullSort, fields: (item: T) => SortFields): T[] {
  return items
    .map((item) => ({ item, ...fields(item) }))
    .sort((a, b) => (sort === "created" ? b.created - a.created : (sort === "repo" && a.repo.localeCompare(b.repo)) || b.updated - a.updated))
    .map(({ item }) => item);
}

const LISTS: ListKey[] = ["mine", "reviewRequested", "involved"];

/** Pull requests labelled `prototype` are listed under Prototypes instead of their own list. */
export const isPrototype = (p: PullSummary) => p.labels.some((l) => l.name.toLowerCase() === "prototype");

/**
 * The lists as shown: filtered, without dismissed pull requests, which are listed apart. Pull
 * requests added by hand are under Added while no other list has them, dismissed or not, labelled
 * prototype or not. My reviews lists the ones waiting for the viewer's review, then the others
 * they're involved in, whatever the order. An open one of the viewer's is with theirs, as GitHub's search lists it a
 * little later (one just opened from a local pull request). Merged lists the viewer's merged since
 * `since` (ms); one merged is in no other list, which may not know yet. Each section is sorted by
 * `sort`, for which merging is the last update of the ones under Merged.
 */
export function arrangePulls(lists: PullLists, filter: string, dismissed: Record<string, true>, since = 0, sort: PullSort = "updated") {
  const merged = lists.merged ?? [];
  const mergedIds = new Set(merged.map((p) => p.id));
  const open = (pulls: PullSummary[]) => pulls.filter((p) => !mergedIds.has(p.id));
  const ids = new Set([...LISTS.flatMap((key) => lists[key]), ...merged].map((p) => p.id));
  const notListed = (lists.added ?? []).filter((p) => !ids.has(p.id));
  const isOwn = (p: PullSummary) => p.state === "open" && p.reasons.includes("author");
  const sorted = (pulls: PullSummary[], updatedAt = (p: PullSummary) => p.updatedAt) =>
    sortPulls(pulls, sort, (p) => ({ repo: repoName(p.repo), created: Date.parse(p.createdAt), updated: Date.parse(updatedAt(p)) }));
  const mine = sorted(open([...notListed.filter(isOwn), ...lists.mine]));
  const requested = sorted(open(lists.reviewRequested));
  const requestedIds = new Set(requested.map((p) => p.id));
  const shown = { mine, involved: [...requested, ...sorted(open(lists.involved).filter((p) => !requestedIds.has(p.id)))] };
  const all = [...shown.mine, ...shown.involved];
  const listed = (pulls: PullSummary[]) => filterPulls(pulls, filter).filter((p) => !dismissed[p.id]);
  const sections = SECTIONS.map((section) => ({
    ...section,
    pulls:
      section.key === "prototypes"
        ? groupStacks(sorted(listed(all.filter(isPrototype))))
        : section.key === "added"
          ? groupStacks(sorted(filterPulls(notListed.filter((p) => !isOwn(p)), filter)))
          : section.key === "merged"
            ? sorted(filterPulls(merged.filter((p) => Date.parse(p.mergedAt ?? p.updatedAt) >= since), filter), (p) => p.mergedAt ?? p.updatedAt)
            : groupStacks(listed(shown[section.key].filter((p) => !isPrototype(p)))),
  }));
  return { sections, dismissed: filterPulls(all, filter).filter((p) => dismissed[p.id]) };
}

/**
 * Pull requests added by hand (as "owner/repo#number") that another list has now, such as one opened
 * on GitHub from Piccolo once GitHub's search finds it. They needn't stay added: that list shows them,
 * and once merged or closed they leave the sidebar with it instead of falling back to Added.
 */
export function addedElsewhere(lists: PullLists): string[] {
  const listed = new Set([...LISTS.flatMap((key) => lists[key]), ...(lists.merged ?? [])].map((p) => `${p.repo}#${p.number}`));
  return lists.added.map((p) => `${p.repo}#${p.number}`).filter((key) => listed.has(key));
}

export function filterPulls(pulls: PullSummary[], filter: string) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return pulls;
  return pulls.filter((p) => {
    const text = `${p.title} ${p.repo} #${p.number} ${p.author?.login ?? ""} ${p.labels.map((l) => l.name).join(" ")}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Which stack a pull request is a layer of, as "owner/repo@number"; null if none. */
export const stackKey = (p: PullSummary) => (p.stack ? `${p.repo}@${p.stack.number}` : null);

/**
 * The layers of a stack in one list stay together, where its first one is listed, top layer
 * first: as GitHub's stack map shows them, with the base branch at the bottom.
 */
export function groupStacks(pulls: PullSummary[]): PullSummary[] {
  const layers = new Map<string, PullSummary[]>();
  for (const p of pulls) {
    const key = stackKey(p);
    if (key) layers.set(key, [...(layers.get(key) ?? []), p]);
  }
  const placed = new Set<string>();
  return pulls.flatMap((p) => {
    const key = stackKey(p);
    if (!key) return [p];
    if (placed.has(key)) return [];
    placed.add(key);
    return layers.get(key)!.sort((a, b) => b.stack!.position - a.stack!.position);
  });
}
