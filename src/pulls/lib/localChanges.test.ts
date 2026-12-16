import { describe, expect, it } from "vitest";
import { localChanges } from "./localChanges";

describe("localChanges", () => {
  it("names what merging would leave out", () => {
    expect(localChanges({ dirty: true, unpushed: 0 })).toBe("uncommitted changes");
    expect(localChanges({ dirty: false, unpushed: 1 })).toBe("1 unpushed commit");
    expect(localChanges({ dirty: true, unpushed: 2 })).toBe("uncommitted changes and 2 unpushed commits");
  });

  it("is null when GitHub has everything, or there's no worktree", () => {
    expect(localChanges({ dirty: false, unpushed: 0 })).toBeNull();
    expect(localChanges({ dirty: false, unpushed: null })).toBeNull();
    expect(localChanges(undefined)).toBeNull();
  });
});
