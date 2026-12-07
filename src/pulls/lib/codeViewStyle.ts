import type { CSSProperties } from "react";

/*
 * How diffs look (components/Files.tsx), taken from the worktree review's (src/lib/codeViewStyle.ts),
 * which uses the same library: GitHub's syntax colours, and the diff colours of styles.css.
 */

/** GitHub's own syntax themes; the diff follows the system's appearance, like the app. */
export const CODE_THEMES = { dark: "github-dark-default", light: "github-light-default" } as const;

/** Code and chrome share the app's fonts. */
export const viewStyle = {
  "--diffs-font-family": '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, monospace',
  "--diffs-font-size": "12px",
  "--diffs-line-height": "20px",
  "--diffs-header-font-family": '"Inter Variable", ui-sans-serif, system-ui, sans-serif',
} as CSSProperties;

/** Injected into each diff's shadow root, where the theme sets its own background. */
export const unsafeCSS = /* css */ `
  :host {
    --diffs-dark-bg: var(--bg);
    --diffs-light-bg: var(--bg);

    /* GitHub's diff colours (see --add-* / --del-* in styles.css): tinted lines, stronger line
       numbers, strongest on the changed words. */
    --diffs-addition-color-override: var(--add);
    --diffs-deletion-color-override: var(--del);
    --diffs-bg-addition-override: var(--add-bg);
    --diffs-bg-addition-number-override: var(--add-gutter);
    --diffs-bg-addition-emphasis-override: var(--add-word);
    --diffs-bg-deletion-override: var(--del-bg);
    --diffs-bg-deletion-number-override: var(--del-gutter);
    --diffs-bg-deletion-emphasis-override: var(--del-word);
    --diffs-fg-number-override: var(--fg-faint);
    --diffs-fg-number-addition-override: var(--fg-muted);
    --diffs-fg-number-deletion-override: var(--fg-muted);
    --diffs-bg-separator-override: var(--hunk-bg);
  }
  /* The library blends those colours into the background again (to 20% or less); use them as
     given, as GitHub does. Unchanged lines blend with the background itself, so stay plain. */
  [data-diff] :is([data-line], [data-no-newline], [data-column-number], [data-gutter-buffer]) {
    --mix-light: 0%;
    --mix-dark: 0%;
  }
  [data-separator] {
    color: var(--hunk-fg);
  }
  /* The file's card (its border and header) is drawn here. */
  [data-diff] {
    border-radius: 0 0 6px 6px;
    overflow: clip;
  }
  /* The app chrome disables selection; code should be selectable. */
  [data-code] {
    user-select: text;
    -webkit-user-select: text;
    cursor: text;
  }
`;
