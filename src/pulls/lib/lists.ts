import type { PullLists, PullSummary } from "../types";

type ListKey = keyof Omit<PullLists, "viewer">;

/** The lists in the order they're shown, and navigated with the keyboard. */
export const SECTIONS = [
  { key: "mine", title: "My pull requests", empty: "None open" },
  { key: "involved", title: "My reviews", empty: "Nothing to review" },
  { key: "added", title: "Added", empty: "None added" },
  { key: "prototypes", title: "Prototypes", empty: "No prototypes" },
  { key: "merged", title: "Merged", empty: "None merged" },
] as const satisfies { key: Exclude<ListKey, "reviewRequested"> | "prototypes"; title: string; empty: string }[];

/** How far back the Merged section goes. */
export type MergedRange = "today" | "week";

/** When the Merged section's `range` starts: today's midnight, or the one seven days before. */
export function mergedSince(range: MergedRange, now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (range === "week" ? 7 : 0)).getTime();
}

const LISTS: ListKey[] = ["mine", "reviewRequested", "involved"];

/** Pull requests labelled `prototype` are listed under Prototypes instead of their own list. */
export const isPrototype = (p: PullSummary) => p.labels.some((l) => l.name.toLowerCase() === "prototype");

/**
 * The lists as shown: filtered, without dismissed pull requests, which are listed apart. Pull
 * requests added by hand are under Added while no other list has them, dismissed or not, labelled
 * prototype or not. My reviews lists the ones waiting for the viewer's review, then the others
 * they're involved in. An open one of the viewer's is with theirs, as GitHub's search lists it a
 * little later (one just opened from a local pull request). Merged lists the viewer's merged since
 * `since` (ms), last merged first; one merged is in no other list, which may not know yet.
 */
export function arrangePulls(lists: PullLists, filter: string, dismissed: Record<string, true>, since = 0) {
  const merged = lists.merged ?? [];
  const mergedIds = new Set(merged.map((p) => p.id));
  const open = (pulls: PullSummary[]) => pulls.filter((p) => !mergedIds.has(p.id));
  const ids = new Set([...LISTS.flatMap((key) => lists[key]), ...merged].map((p) => p.id));
  const notListed = (lists.added ?? []).filter((p) => !ids.has(p.id));
  const isOwn = (p: PullSummary) => p.state === "open" && p.reasons.includes("author");
  const own = notListed.filter(isOwn);
  const mine = (own.length ? [...own, ...lists.mine].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : lists.mine).filter((p) => !mergedIds.has(p.id));
  const requested = open(lists.reviewRequested);
  const requestedIds = new Set(requested.map((p) => p.id));
  const shown = { mine, involved: [...requested, ...open(lists.involved).filter((p) => !requestedIds.has(p.id))] };
  const all = [...shown.mine, ...shown.involved];
  const listed = (pulls: PullSummary[]) => filterPulls(pulls, filter).filter((p) => !dismissed[p.id]);
  const sections = SECTIONS.map((section) => ({
    ...section,
    pulls:
      section.key === "prototypes"
        ? groupStacks(listed(all.filter(isPrototype)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
        : section.key === "added"
          ? groupStacks(filterPulls(notListed.filter((p) => !isOwn(p)), filter))
          : section.key === "merged"
            ? filterPulls(merged.filter((p) => Date.parse(p.mergedAt ?? p.updatedAt) >= since), filter)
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
 * The layers of a stack in one list stay together, where its first one is listed (the one changed
 * last), top layer first: as GitHub's stack map shows them, with the base branch at the bottom.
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
