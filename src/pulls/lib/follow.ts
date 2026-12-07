import { createContext, useContext } from "react";
import { useStore } from "../store";

/**
 * How a view follows a link to another pull request, where the store's `follow` (showing it in
 * place) doesn't fit: on the Worktrees tab, the linked one shows on the Pull requests tab instead.
 */
export const FollowContext = createContext<((key: string) => void) | null>(null);

/** Shows a pull request linked from the one shown (`<owner>/<repo>#<number>`). */
export function useFollow() {
  const follow = useStore((s) => s.follow);
  return useContext(FollowContext) ?? follow;
}
