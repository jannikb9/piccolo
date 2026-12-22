import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { MergedRange, PullSort } from "./lib/lists";
import type { PullSummary } from "./types";

/** How a diff is laid out: one column, or the old and new versions side by side. */
export type DiffLayout = "unified" | "split";

type State = {
  /** The pull request shown, as "owner/repo#number". */
  selected: string | null;
  /** When each pull request (by id) was last looked at: its `updatedAt` then. */
  seen: Record<string, string>;
  /** Whether pull requests listed before were taken as seen, so the first launch isn't all unread. */
  baselined: boolean;
  /** Pull requests (by id) taken off the lists, such as old ones nobody merged, until restored. */
  dismissed: Record<string, true>;
  /** Pull requests added to the sidebar by hand, as "owner/repo#number", newest first. */
  added: string[];
  /** The layout chosen in Files changed; a narrow diff shows unified regardless. */
  layout: DiffLayout;
  /** The pull request shown before a link in it was followed, to go back to. */
  previous: string | null;
  /** How far back the Merged section goes. */
  mergedRange: MergedRange;
  setMergedRange: (range: MergedRange) => void;
  /** What the sidebar's sections are sorted by. */
  sort: PullSort;
  setSort: (sort: PullSort) => void;
  /** The sidebar's sections that aren't shown, by key: "local", a list's, or "dismissed". */
  hiddenSections: Record<string, true>;
  /** Hides a section of the sidebar, or shows it again. */
  toggleSection: (key: string) => void;
  showAllSections: () => void;
  /** Words the sidebar's list is filtered by; not kept. */
  filter: string;
  select: (key: string | null) => void;
  /** Shows a pull request linked from the one shown, which `previous` keeps. */
  follow: (key: string) => void;
  setLayout: (layout: DiffLayout) => void;
  setFilter: (filter: string) => void;
  add: (key: string) => void;
  /** Takes a pull request added by hand off the sidebar. */
  remove: (key: string) => void;
  dismiss: (id: string) => void;
  restore: (id: string) => void;
  markSeen: (id: string, updatedAt: string) => void;
  /** Takes the pull requests listed for the first time as seen. */
  baseline: (pulls: PullSummary[]) => void;
};

export const pullKey = (p: { repo: string; number: number }) => `${p.repo}#${p.number}`;

export const useStore = create<State>()(
  persist(
    (set) => ({
      selected: null,
      seen: {},
      baselined: false,
      dismissed: {},
      added: [],
      layout: "unified",
      previous: null,
      filter: "",
      mergedRange: "today",
      setMergedRange: (mergedRange) => set({ mergedRange }),
      sort: "updated",
      setSort: (sort) => set({ sort }),
      hiddenSections: {},
      toggleSection: (key) =>
        set((s) => {
          const { [key]: hidden, ...rest } = s.hiddenSections;
          return { hiddenSections: hidden ? rest : { ...rest, [key]: true } };
        }),
      showAllSections: () => set({ hiddenSections: {} }),
      select: (selected) => set({ selected, previous: null }),
      follow: (key) => set((s) => (s.selected === key ? s : { selected: key, previous: s.selected })),
      setLayout: (layout) => set({ layout }),
      setFilter: (filter) => set({ filter }),
      add: (key) => set((s) => ({ added: [key, ...s.added.filter((k) => k !== key)] })),
      remove: (key) => set((s) => ({ added: s.added.filter((k) => k !== key) })),
      dismiss: (id) => set((s) => ({ dismissed: { ...s.dismissed, [id]: true } })),
      restore: (id) =>
        set((s) => {
          const { [id]: _, ...dismissed } = s.dismissed;
          return { dismissed };
        }),
      markSeen: (id, updatedAt) => set((s) => (s.seen[id] === updatedAt ? s : { seen: { ...s.seen, [id]: updatedAt } })),
      baseline: (pulls) =>
        set((s) => {
          if (s.baselined) return s;
          const seen = { ...s.seen };
          for (const p of pulls) seen[p.id] ??= p.updatedAt;
          return { seen, baselined: true };
        }),
    }),
    { name: "piccolo.pulls", partialize: ({ previous: _, filter: __, ...kept }) => kept },
  ),
);

/** Changed since it was last looked at. */
export const isUnread = (seen: Record<string, string>, p: PullSummary) => !seen[p.id] || seen[p.id] < p.updatedAt;
