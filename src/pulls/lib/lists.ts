import type { PullLists, PullSummary } from "../types";

type ListKey = keyof Omit<PullLists, "viewer">;

/** The lists in the order they're shown, and navigated with the keyboard. */
export const SECTIONS = [
  { key: "mine", title: "Your pull requests", empty: "None open" },
  { key: "reviewRequested", title: "Review requested", empty: "Nothing waiting on you" },
  { key: "involved", title: "Involved", empty: "Nothing else" },
  { key: "added", title: "Added", empty: "None added" },
  { key: "prototypes", title: "Prototypes", empty: "No prototypes" },
] as const satisfies { key: ListKey | "prototypes"; title: string; empty: string }[];

const LISTS: ListKey[] = ["mine", "reviewRequested", "involved"];

/** Pull requests labelled `prototype` are listed under Prototypes instead of their own list. */
export const isPrototype = (p: PullSummary) => p.labels.some((l) => l.name.toLowerCase() === "prototype");

/**
 * The lists as shown: filtered, without dismissed pull requests, which are listed apart. Pull
 * requests added by hand are under Added while no other list has them, dismissed or not, labelled
 * prototype or not.
 */
export function arrangePulls(lists: PullLists, filter: string, dismissed: Record<string, true>) {
  const all = LISTS.flatMap((key) => lists[key]);
  const ids = new Set(all.map((p) => p.id));
  const listed = (pulls: PullSummary[]) => filterPulls(pulls, filter).filter((p) => !dismissed[p.id]);
  const sections = SECTIONS.map((section) => ({
    ...section,
    pulls:
      section.key === "prototypes"
        ? groupStacks(listed(all.filter(isPrototype)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
        : section.key === "added"
          ? groupStacks(filterPulls((lists.added ?? []).filter((p) => !ids.has(p.id)), filter))
          : groupStacks(listed(lists[section.key].filter((p) => !isPrototype(p)))),
  }));
  return { sections, dismissed: filterPulls(all, filter).filter((p) => dismissed[p.id]) };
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
