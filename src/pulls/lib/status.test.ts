import { describe, expect, it } from "vitest";
import type { Check } from "../types";
import { rerunnable } from "./status";

const check = (id: string, status: Check["status"], run: number | null, job: number | null = Number(id)): Check => ({
  id,
  name: id,
  group: "Validate PR",
  status,
  description: null,
  url: null,
  required: false,
  startedAt: null,
  completedAt: null,
  job,
  run,
});

describe("rerunnable", () => {
  it("offers failed GitHub Actions jobs of finished workflow runs", () => {
    const checks = [
      check("1", "failure", 10),
      check("2", "success", 10),
      check("3", "failure", 20),
      check("4", "pending", 20),
      check("5", "failure", null, null),
      check("6", "cancelled", 30),
    ];
    expect(rerunnable(checks).map((c) => c.id)).toEqual(["1"]);
  });
});
