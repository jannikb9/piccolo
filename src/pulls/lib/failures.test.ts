import { describe, expect, it } from "vitest";
import { readFailures } from "./failures";

/** As GitHub serves a job's log: each line timestamped, colors kept. */
const log = (lines: string[]) => lines.map((l, i) => `2026-11-25T17:53:15.${String(i).padStart(7, "0")}Z ${l}`).join("\n");

describe("readFailures", () => {
  it("reads Vitest's failed tests, with their errors", () => {
    const failures = readFailures(
      log([
        " \x1b[32m✓\x1b[39m src/ok.test.ts (3 tests) 12ms",
        "",
        "\x1b[31m⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\x1b[39m",
        "",
        "\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m tests/routes/zones.test.ts > POST /zones > when a postcode is in two zones, then it responds with a 400",
        "\x1b[31mAssertionError: expected 422 to be 400 // Object.is equality\x1b[39m",
        "",
        "- Expected",
        "+ Received",
        "",
        " ❯ tests/routes/zones.test.ts:161:33",
        "    161|     expect(response.statusCode).toBe(400)",
        "       |                                 ^",
        "",
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
        "",
        " Test Files  1 failed | 386 passed (387)",
        "##[error]Process completed with exit code 1.",
      ]),
    );
    expect(failures).toEqual({
      kind: "tests",
      tests: [
        {
          task: null,
          project: null,
          file: "tests/routes/zones.test.ts",
          suites: ["POST /zones"],
          name: "when a postcode is in two zones, then it responds with a 400",
          message: "AssertionError: expected 422 to be 400 // Object.is equality",
          details: [
            "AssertionError: expected 422 to be 400 // Object.is equality",
            "",
            "- Expected",
            "+ Received",
            "",
            " ❯ tests/routes/zones.test.ts:161:33",
            "    161|     expect(response.statusCode).toBe(400)",
            "       |                                 ^",
          ].join("\n"),
          attempts: 1,
        },
      ],
    });
  });

  it("keeps to one package's lines where Turbo runs several at once", () => {
    const failures = readFailures(
      log([
        "web:test: ⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯",
        "web:test: ",
        "web:test:  FAIL   unit  src/importer.test.tsx > importer > fields > returns the fields in order",
        "web:test:  FAIL   unit  src/importer.test.tsx > importer > submit > imports the stops",
        "@local/ui:test:  ✓ src/button.test.tsx (2 tests) 4ms",
        "web:test: Error: [vitest] No \"storage\" export is defined on the mock.",
        "web:test:  ❯ src/storage.ts:12:10",
        "web:test: ",
        "web:test: ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯",
        "web:test: ",
        "web:test:  Test Files  1 failed | 548 passed (549)",
      ]),
    );
    expect(failures.kind === "tests" && failures.tests.map((t) => [t.task, t.project, t.suites.join(" > "), t.name, t.message, t.details])).toEqual([
      ["web", "unit", "importer > fields", "returns the fields in order", 'Error: [vitest] No "storage" export is defined on the mock.', 'Error: [vitest] No "storage" export is defined on the mock.\n ❯ src/storage.ts:12:10'],
      ["web", "unit", "importer > submit", "imports the stops", 'Error: [vitest] No "storage" export is defined on the mock.', 'Error: [vitest] No "storage" export is defined on the mock.\n ❯ src/storage.ts:12:10'],
    ]);
  });

  it("counts a retried test once, with its first error", () => {
    const failures = readFailures(
      log([
        "⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯",
        " FAIL   browser (chromium)  src/pickers.browser.test.tsx > selects Done by keyboard",
        "AssertionError: expected \"closed\", got \"open\"",
        "⎯⎯⎯⎯[1/3]⎯",
        " FAIL   browser (chromium)  src/pickers.browser.test.tsx > selects Done by keyboard",
        " FAIL   browser (chromium)  src/pickers.browser.test.tsx > selects Done by keyboard",
        "TimeoutError: element not found",
        "⎯⎯⎯⎯[2/3]⎯",
        " Test Files  1 failed (1)",
      ]),
    );
    expect(failures).toMatchObject({
      kind: "tests",
      tests: [{ project: "browser (chromium)", name: "selects Done by keyboard", message: 'AssertionError: expected "closed", got "open"', attempts: 3 }],
    });
  });

  it("reads a test file that failed as a whole", () => {
    const failures = readFailures(
      log([
        "⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯",
        "",
        " FAIL  src/lib/broken.test.ts [ src/lib/broken.test.ts ]",
        "Error: Transform failed with 1 error:",
        "[PARSE_ERROR] Unexpected token",
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
        "",
        "⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯",
        " FAIL  not a test",
      ]),
    );
    expect(failures).toMatchObject({ kind: "tests", tests: [{ file: "src/lib/broken.test.ts", name: null, suites: [], message: "Error: Transform failed with 1 error:" }] });
    expect(failures.kind === "tests" && failures.tests).toHaveLength(1);
  });

  it("shows the errors of a job without tests, but not its exit code", () => {
    expect(
      readFailures(
        log([
          "##[warning]lib/links.ts:92:30: Function has too many parameters (4).",
          "##[error]tests/export.test.ts:15:3: 'DocumentReference' import is restricted.",
          "##[error]Process completed with exit code 1.",
        ]),
      ),
    ).toEqual({ kind: "errors", lines: ["tests/export.test.ts:15:3: 'DocumentReference' import is restricted."] });
  });

  it("shows what the step that failed printed, without its command", () => {
    expect(
      readFailures(
        log([
          "##[group]Run yarn dedupe --check",
          "yarn dedupe --check || exit 1",
          "##[endgroup]",
          "➤ YN0000: 3 packages can be deduped",
          "Please run `yarn dedupe` locally and commit the yarn.lock.",
          "",
          "##[error]Process completed with exit code 1.",
          "Post job cleanup.",
        ]),
      ),
    ).toEqual({ kind: "end", lines: ["➤ YN0000: 3 packages can be deduped", "Please run `yarn dedupe` locally and commit the yarn.lock."] });
    expect(readFailures(log(["Cleaning up orphan processes"]))).toEqual({ kind: "none" });
  });
});
