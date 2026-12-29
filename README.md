<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" alt="Piccolo app icon">
</p>

<h1 align="center">Piccolo</h1>

<p align="center">
  <b>Local pull requests for your coding agent.</b><br>
  Catch the bug before you push.
</p>

<p align="center">
  <a href="https://github.com/jannikb9/piccolo/releases/latest"><img src="https://img.shields.io/github/v/release/jannikb9/piccolo" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jannikb9/piccolo" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS on Apple Silicon and Intel">
</p>

Piccolo is a free, open-source macOS app for reviewing AI-written code before it leaves your Mac. Your coding agent opens a **local pull request** from its branch. You read the diff as you would on GitHub, comment on the lines that are wrong, and send your review straight back to the agent. It fixes the code and replies in your threads. When the branch is right, one click turns it into a draft on GitHub.

It works with **Claude Code** and **Codex** out of the box, and with Cursor, Gemini CLI, GitHub Copilot, OpenCode or any other agent that can run a shell command.

<p align="center">
  <a href="docs/piccolo.mp4"><img src="docs/piccolo.webp" alt="A short video: coding agents open local pull requests in Piccolo, you comment on a line that’s wrong, Claude fixes it and replies, and you create the pull request on GitHub."></a>
</p>

## Why review locally?

A coding agent writes a branch in minutes. Reading it is still your job, and the usual places to do that are a poor fit. A terminal has no diff, an editor’s diff has no threads, and a pull request on GitHub means pushing code nobody has read.

- **Nothing is pushed until you’ve read it.** No first drafts in your team’s inbox, and no CI runs on them.
- **Your comments go to the agent, not into a chat box.** **Request changes** sends every comment to the agent’s session, with the lines it’s about. The answers come back in the same threads.
- **Another agent can review first.** Ask Codex to read Claude’s branch, or the other way round. Its comments land on the lines, and you decide which ones count.
- **It ends as a normal pull request.** **Create on GitHub** pushes the branch and opens a draft. Piccolo keeps following it there: checks, reviews and merging.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/jannikb9/piccolo/main/install.sh | sh
```

The installer puts Piccolo in Applications and the `piccolo` command in `~/.local/bin`. Make sure that directory is on your agent’s `PATH`, then open Piccolo. It runs on macOS, on Apple Silicon and Intel, and needs Git.

Now ask your agent to **open a local PR in Piccolo**. To make that the default, add this to `AGENTS.md` or `CLAUDE.md`.

```text
When your changes are ready for review, run this from your branch’s worktree:
piccolo pr create --title "<short title>" "<what changed and why>"
Wait for my review before pushing.
```

For pull requests on GitHub, install the [GitHub CLI](https://cli.github.com/) and sign in with `gh auth login`.

## How a review goes

<img src="docs/review.png" alt="Piccolo reviewing a local pull request: a line comment on the diff says a chess knight can land on its own pieces, and Claude replies in the thread that it’s fixed">

1. **The agent opens a local pull request.** `piccolo pr create` gives its branch a title and a description. It shows under **Local** in the sidebar, and nothing is pushed.
2. **Read the diff.** Open **Files changed**. Hide import or whitespace changes, ⌘-click a name to see where it’s defined, and mark the files you’re done with as viewed.
3. **Request changes.** Comment on a line or drag over several, in Markdown, with screenshots if they help. Click **Request changes** and Piccolo sends your comments to the agent’s session. Its replies appear in the same threads.
4. **Check the fix.** The agent commits its fix and answers in the thread. Resolve what’s settled, and pick the new commits in the commit menu if you’d rather not read the whole diff again. Want a second opinion? **Review** asks another agent to read the diff.
5. **Create it on GitHub.** **Create on GitHub** pushes the branch and opens a draft with the same title and description. The draft takes the local pull request’s place in the sidebar. Your local review comments stay on your Mac.

## Which agents work with Piccolo?

| Agent | Opens local pull requests | Gets your review |
| --- | --- | --- |
| Claude Code, CLI and desktop app | Yes | In one click from Piccolo |
| Codex, CLI and desktop app | Yes | In one click from Piccolo |
| Cursor, Gemini CLI, GitHub Copilot, OpenCode and others | Yes | **Copy prompt**, then paste it into the agent |

Any agent that can run shell commands can use the `piccolo` command to open a pull request and to read and answer comments. For Claude Code and Codex, Piccolo also finds the running sessions on a branch, so you pick one and send.

## Questions

### What is a local pull request?

A pull request that exists only on your Mac: a title, a description and review threads for a branch in a Git worktree. It looks and works like one on GitHub, but nothing is pushed and nobody else sees it until you create it on GitHub.

### Does my code leave my Mac?

Not through Piccolo. It has no account, no server and no analytics. Local pull requests, comments and pasted screenshots are stored on your Mac. Piccolo contacts GitHub only for pull requests there, through your own `gh` login, and to check for new releases. What your coding agent sends to its model is up to the agent.

### How is this different from a draft pull request on GitHub?

A draft is already pushed: CI runs on it and your team can see it. A local pull request comes before that. Your comments also reach the agent directly, instead of you copying them from GitHub into a chat.

### Do I need GitHub?

No. Local pull requests need only Git. With the GitHub CLI signed in, Piccolo can also create the pull request on GitHub and show your open pull requests, review requests, checks and conversations.

### Can I review my teammates’ pull requests?

Yes. The sidebar lists the pull requests waiting for your review. Read one right away, or check its branch out in a worktree and go through it with an agent.

### Is Piccolo free? Does it run on Windows or Linux?

It’s free and open source under the MIT license. It runs on macOS only.

## More

<details>
<summary>The <code>piccolo</code> command</summary>

Agents use it to open pull requests and to work on review comments. Commands work on the pull request of the current folder’s branch, or on the one `--pr <branch, link or number>` names. Comment ids are enough by themselves.

| Command | What it does |
| --- | --- |
| `piccolo pr create --title <title> <description>` | Opens a local pull request for the branch |
| `piccolo pr view`, `pr edit`, `pr close` | Shows, changes or closes it |
| `piccolo comments` | Lists the open review comments |
| `piccolo reply <id> <message>` | Answers a comment; with `--github`, one added from GitHub is answered there, too |
| `piccolo comment <file>:<line> <message>` | Comments on a line, as a reviewing agent does |
| `piccolo guide` | Tells an agent how to review the branch or address its comments |

`piccolo --help` lists the rest.

</details>

<details>
<summary>Local branches and agent sessions</summary>

A local pull request belongs to a branch checked out in a Git worktree. Piccolo finds worktrees in repositories where agents open local pull requests and in repositories you add.

An agent running outside the worktree can open its pull request with `cd <worktree> && piccolo pr create`. Once it runs a Piccolo command there, its session appears alongside the others for that worktree.

If you open a pull request for the branch on GitHub some other way, Piccolo closes the local one.

</details>

<details>
<summary>GitHub reviews, checks and notifications</summary>

The sidebar lists your pull requests under **My pull requests**. **My reviews** has the ones waiting for your personal review, then those you’ve commented on or reviewed. Those labeled `prototype` appear under **Prototypes**. Press **A** to add one by title, repository and number, or URL. To hide a section you don’t use, point at its header and click the eye; the button beside the filter brings it back.

On a GitHub pull request, **Overview** shows checks, failed tests, previews, reviews and conversations. You can edit the description, reply, rerun jobs, update the branch or merge. **Actions in Overview affect GitHub.** Comments in **Files changed** stay local, even after you create the pull request on GitHub.

Piccolo refreshes when you return to it and notifies you about new comments, replies and mentions.

</details>

<details>
<summary>Keyboard shortcuts and worktree cleanup</summary>

| Shortcut | Action |
| --- | --- |
| J / K | Move through pull requests |
| F | Switch between Overview and Files changed |
| O | Open the pull request on GitHub |
| D | Dismiss a pull request from the list |
| ⌥⌘R | Refresh GitHub |
| ⇧⌘K | Open Clean Up Worktrees |

**File → Clean Up Worktrees…** lists worktrees by the state of their pull request. **Delete merged or closed** skips worktrees with uncommitted changes and keeps the branches. You can also add a repository here.

</details>

<details>
<summary>Open a GitHub pull request from another app</summary>

Use `piccolo://pull?url=<URL-encoded GitHub PR URL>` to open a pull request in Piccolo.

```sh
open 'piccolo://pull?url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F123'
```

Piccolo accepts `https://github.com/<owner>/<repo>/pull/<number>` links. It finds your clone by its Git remote or asks you to locate it. If needed, Piccolo fetches the branch and creates a worktree. Forks use a local `pr/<number>` branch without a push upstream.

</details>

## License

[MIT](LICENSE). What changed in each release is in the [changelog](CHANGELOG.md), and bugs and ideas are welcome as [issues](https://github.com/jannikb9/piccolo/issues).
