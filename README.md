<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" alt="">
</p>

<h1 align="center">Piccolo</h1>

<p align="center">Review your agent’s code before you push.</p>

<p align="center">
  <a href="https://github.com/jannikb9/piccolo/releases/latest"><img src="https://img.shields.io/github/v/release/jannikb9/piccolo" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jannikb9/piccolo" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS">
</p>

Piccolo is a macOS app for reviewing code in **local pull requests**. Your coding agent opens one from its branch. You comment on the diff, the agent makes the fix, and you check what changed. The whole review can happen before the first push.

https://github.com/user-attachments/assets/0fb8278a-aa4b-4e97-a891-ce1ced5846e7

## Try it on your next branch

Install Piccolo and open it from Applications.

```sh
curl -fsSL https://raw.githubusercontent.com/jannikb9/piccolo/main/install.sh | sh
```

The installer puts the `piccolo` command in `~/.local/bin`. Make sure that directory is on your agent’s `PATH`.

Ask your agent to **open a local PR in Piccolo**. To make that the default, add this to `AGENTS.md` or `CLAUDE.md`.

```text
When your changes are ready for review, run this from your branch’s worktree:
piccolo pr create --title "<short title>" "<what changed and why>"
Wait for my review before pushing.
```

## From local review to GitHub

1. **Read the diff.** Pick the PR under **Local** and open **Files changed**. Hide import changes or ⌘-click a name to see its definition.
2. **Ask for a fix.** Comment on a line and click **Request changes**. Piccolo sends your feedback to the connected agent. Its replies appear in the same threads.
3. **Check the fix.** Open **All commits** and choose **Since you requested changes** to see only the new commits. Want a second opinion? Use **Review** to ask another agent to read the diff.
4. **Open a draft.** Click **Create on GitHub** to push the branch and open a draft with the same title and description. The draft replaces the local PR in the sidebar. Your local review comments stay on your Mac.

For GitHub features, install the [GitHub CLI](https://cli.github.com/) and sign in with `gh auth login`.

## Which agents work with Piccolo?

**Claude Code and Codex** support direct requests in both the CLI and desktop apps. Pick a connected session to send a review or request changes.

**Other agents** can use **Copy prompt**. Paste it into any session that can run shell commands, including Cursor, Gemini CLI, GitHub Copilot and OpenCode. The agent uses `piccolo` to read and answer comments.

<details>
<summary>Local branches and agent sessions</summary>

A local PR belongs to a branch checked out in a Git worktree. Piccolo finds worktrees in repositories where agents open local PRs and in repositories you add.

An agent running outside the worktree can target it with `piccolo -C <worktree> pr create`. Once it runs a Piccolo command there, its session appears alongside the others for that worktree.

Use `piccolo pr view`, `piccolo pr edit` or `piccolo pr close` to manage a local PR. If you open a GitHub PR for the branch elsewhere, Piccolo closes the local one automatically.

</details>

<details>
<summary>GitHub reviews, checks and notifications</summary>

The sidebar groups your PRs, requests for your personal review, and PRs you’re assigned to or have commented on or reviewed. PRs labeled `prototype` appear under **Prototypes**. Press **A** to add a PR by title, repository and number, or URL.

On a GitHub PR, **Overview** shows checks, failed tests, previews, reviews and conversations. You can edit the description, reply, rerun jobs, update the branch or merge. **Actions in Overview affect GitHub.** Comments in **Files changed** stay local, even after you publish.

Read a remote diff immediately or check out the branch in a worktree to review it with an agent. Piccolo refreshes when you return and notifies you about new comments, replies and mentions.

</details>

<details>
<summary>Keyboard shortcuts and worktree cleanup</summary>

| Shortcut | Action |
| --- | --- |
| J / K | Move through pull requests |
| F | Switch between Overview and Files changed |
| O | Open the PR on GitHub |
| D | Dismiss a PR from the list |
| ⌥⌘R | Refresh GitHub |
| ⇧⌘K | Open Clean Up Worktrees |

**File → Clean Up Worktrees…** lists worktrees by PR status. **Delete merged or closed** skips worktrees with uncommitted changes and keeps the branches. You can also add a repository here.

</details>

<details>
<summary>Open a GitHub PR from another app</summary>

Use `piccolo://pull?url=<URL-encoded GitHub PR URL>` to open a pull request in Piccolo.

```sh
open 'piccolo://pull?url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F123'
```

Piccolo accepts `https://github.com/<owner>/<repo>/pull/<number>` links. It finds your clone by its Git remote or asks you to locate it. If needed, Piccolo fetches the branch and creates a worktree. Forks use a local `pr/<number>` branch without a push upstream.

</details>
