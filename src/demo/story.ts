// What happens in the README demo: Claude has added knight moves to a chess engine and opened a
// local pull request. The reviewer reads the diff and comments on a bug (a knight can land on its
// own pieces), requests changes, and Claude fixes it and replies. The reviewer
// resolves the comment and creates the pull request on GitHub. Kept small and plain so someone
// seeing it for the first time can follow the code and the comment.

export const REPO = "~/code/chess";
export const WORKTREE = `${REPO}/chess.knight-moves`;
export const BRANCH = "feat/knight-moves";
/** What other agents opened, minutes ago: the sidebar's rows below the story's pull request. */
export const OTHER_PULLS: { title: string; branch: string; agent: "claude" | "codex"; minutes: number }[] = [
  { title: "Flip the board for black", branch: "feat/flip-board", agent: "codex", minutes: 2 },
  { title: "Undo the last move", branch: "feat/undo", agent: "claude", minutes: 4 },
  { title: "Detect stalemate", branch: "feat/stalemate", agent: "claude", minutes: 7 },
  { title: "Add a chess clock", branch: "feat/clock", agent: "codex", minutes: 11 },
  { title: "Export games as PGN", branch: "feat/pgn", agent: "claude", minutes: 16 },
];
export const worktreeOf = (branch: string) => `${REPO}/chess.${branch.split("/").pop()}`;

export const SESSION_TITLE = "Add knight moves";

/** The local pull request, as Claude opened it: what `piccolo pr create` is given in the video. */
export const PULL = { title: "Knight moves", body: "Knights move in an L, and can jump over pieces." };

/** The repository on GitHub, whose owner is the reviewer, and the number the pull request gets there. */
export const GITHUB = { repo: "alex/chess", viewer: "alex", number: 42 };

const lines = (...l: string[]) => l.join("\n") + "\n";

const KNIGHT_TEST = lines(
  'import { expect, test } from "vitest";',
  'import { Board } from "../src/board";',
  'import { knightMoves } from "../src/moves/knight";',
  "",
  'test("a knight in the middle has eight moves", () => {',
  '  const board = Board.withPieces({ d4: "white knight" });',
  '  expect(knightMoves(board, "d4")).toHaveLength(8);',
  "});",
);

/** Each file on `main`, as Claude first wrote it (`v1`), and after it addressed the review (`v2`). */
export const FILES: { path: string; main: string; v1: string; v2: string }[] = [
  {
    path: "src/moves/knight.ts",
    main: "",
    v1: lines(
      'import type { Board, Square } from "../board";',
      "",
      "/** Every jump a knight makes: two squares one way, one to the side. */",
      "const JUMPS = [",
      "  [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],",
      "];",
      "",
      "/** The squares the knight on `from` can move to. */",
      "export function knightMoves(board: Board, from: Square): Square[] {",
      "  const [file, rank] = board.coordinates(from);",
      "  const moves: Square[] = [];",
      "  for (const [df, dr] of JUMPS) {",
      "    const to = board.square(file + df, rank + dr);",
      "    if (to) moves.push(to);",
      "  }",
      "  return moves;",
      "}",
    ),
    v2: lines(
      'import type { Board, Square } from "../board";',
      "",
      "/** Every jump a knight makes: two squares one way, one to the side. */",
      "const JUMPS = [",
      "  [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],",
      "];",
      "",
      "/** The squares the knight on `from` can move to. */",
      "export function knightMoves(board: Board, from: Square): Square[] {",
      "  const [file, rank] = board.coordinates(from);",
      "  const color = board.pieceAt(from)?.color;",
      "  const moves: Square[] = [];",
      "  for (const [df, dr] of JUMPS) {",
      "    const to = board.square(file + df, rank + dr);",
      "    // A knight can't land on one of its own pieces.",
      "    if (to && board.pieceAt(to)?.color !== color) moves.push(to);",
      "  }",
      "  return moves;",
      "}",
    ),
  },
  {
    path: "test/knight.test.ts",
    main: "",
    v1: KNIGHT_TEST,
    v2: KNIGHT_TEST,
  },
];

/** Files the branch doesn't change, which ⌘-click can open. */
export const UNCHANGED_FILES: Record<string, string> = {
  "src/board.ts": lines(
    '/** A name like "e4", from "a1" to "h8". */',
    "export type Square = string;",
    "",
    'export type Piece = { color: "white" | "black"; kind: string };',
    "",
    "/** The pieces on a chessboard, and where they are. */",
    "export class Board {",
    "  private pieces = new Map<Square, Piece>();",
    "",
    '  /** A board with only these pieces, like `{ d4: "white knight" }`. */',
    "  static withPieces(pieces: Record<Square, string>): Board {",
    "    const board = new Board();",
    "    for (const [at, name] of Object.entries(pieces)) {",
    '      const [color, kind] = name.split(" ") as [Piece["color"], string];',
    "      board.pieces.set(at, { color, kind });",
    "    }",
    "    return board;",
    "  }",
    "",
    "  /** The file (a–h) and rank (1–8) of `at`, both as numbers from 1 to 8. */",
    "  coordinates(at: Square): [number, number] {",
    "    return [at.charCodeAt(0) - 96, Number(at[1])];",
    "  }",
    "",
    '  /** `file` and `rank` as a name like "e4", or `null` when that\'s off the board. */',
    "  square(file: number, rank: number): Square | null {",
    "    if (file < 1 || file > 8 || rank < 1 || rank > 8) return null;",
    "    return String.fromCharCode(96 + file) + rank;",
    "  }",
    "",
    "  /** The piece on `at`, if there is one. */",
    "  pieceAt(at: Square): Piece | undefined {",
    "    return this.pieces.get(at);",
    "  }",
    "}",
  ),
};

/** What the reviewer types, on which line of v1, and the line it sits on after Claude's changes. */
export const REVIEWER_COMMENT = {
  path: "src/moves/knight.ts",
  line: 14,
  v2: [16, 16] as [number, number],
  body: "A knight can land on its own pieces here.",
};

/** Claude's answer to it. */
export const CLAUDE_REPLY = "Fixed. Knights now skip squares that hold their own pieces.";

export const COMMITS = {
  v1: "Generate knight moves",
  v2: "Keep knights off their own pieces",
};
