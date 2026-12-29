import { useEffect, useId } from "react";
import { useStore } from "../store";

/** The components with unsent text of their own (`useUnsentText`). */
const components = new Set<string>();

/** For text a component keeps to itself: tells `hasUnsentText` about it while `unsent`. */
export function useUnsentText(unsent: boolean) {
  const id = useId();
  useEffect(() => {
    if (!unsent) return;
    components.add(id);
    return () => void components.delete(id);
  }, [id, unsent]);
}

/** Whether something written or pasted isn't sent or saved yet. A restart would lose it: drafts are only in memory. */
export function hasUnsentText(): boolean {
  const { drafts, replyDrafts, editDrafts, generalDrafts, draftImages } = useStore.getState();
  const texts = [...Object.values(drafts).map((d) => d.body), ...[replyDrafts, editDrafts, generalDrafts].flatMap((d) => Object.values(d))];
  return components.size > 0 || texts.some((text) => text.trim()) || Object.values(draftImages).some((images) => images.length > 0);
}
