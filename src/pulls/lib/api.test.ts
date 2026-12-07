import { afterEach, describe, expect, it, vi } from "vitest";
import { githubQuery } from "./api";

const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("githubQuery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks nothing while GitHub's rate limit is reached, a minute and then longer", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-25T20:30:00Z") });
    const limited = { error: "API rate limit already exceeded for user ID 1." };
    const fetch = vi.fn(() => answer(500, limited));
    vi.stubGlobal("fetch", fetch);

    await expect(githubQuery("{ viewer { login } }")).rejects.toThrow("API rate limit");
    await expect(githubQuery("{ viewer { login } }")).rejects.toThrow("Piccolo asks again");
    expect(fetch).toHaveBeenCalledTimes(1);

    // Still limited after a minute: the next pause is two.
    vi.advanceTimersByTime(60_000);
    await expect(githubQuery("{ viewer { login } }")).rejects.toThrow("API rate limit");
    vi.advanceTimersByTime(90_000);
    await expect(githubQuery("{ viewer { login } }")).rejects.toThrow("Piccolo asks again");
    expect(fetch).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(30_000);
    fetch.mockImplementation(() => answer(200, { data: { viewer: { login: "ada" } } }));
    await expect(githubQuery("{ viewer { login } }")).resolves.toEqual({ viewer: { login: "ada" } });
  });
});
