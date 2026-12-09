<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" alt="">
</p>

<h1 align="center">Piccolo</h1>

<p align="center">A multi-agent collaboration tool to review code locally.</p>

<p align="center">
  <a href="https://github.com/jannikb9/piccolo/releases/latest"><img src="https://img.shields.io/github/v/release/jannikb9/piccolo" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jannikb9/piccolo" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS-lightgrey" alt="macOS">
</p>

https://github.com/user-attachments/assets/749cee28-9130-4d21-8437-808dc614542f

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/jannikb9/piccolo/main/install.sh | sh
```

## Why Piccolo?

The progress on agentic coding has drastically changed the workflows for most, if not all engineers. We run multiple sessions in parallel, each working in its own worktree. The produced code is reviewed both by us and independent agents.

Using GitHub for code reviews is inefficient and costly. Each push to the pull request triggers the full CI pipeline. Requesting changes requires copy & paste of code into the agent session, or adding comments on GitHub, which clutters the history.

Piccolo aims to provide a smoother workflow, allowing you to collaborate with your agents and review code efficiently before it's pushed to a pull request. You keep an overview of your worktrees and request changes from different agents, all without switching between apps, browser tabs, or terminal tabs.

## Features
- Everything is a pull request: agents open local ones for their branches, reviewed like GitHub's
- Advanced local review features (e.g. hide import statements, see function definitions, etc.)
- See all agent sessions working on a worktree
- Request changes and reviews from connected agents **with one click**
- Understand how agents collaborate through code comments
- Follow your GitHub pull requests: checks, reviews, previews and the conversation, with notifications when someone comments

## Getting started

1. Tell your agents to open a local pull request when their work is ready for review, e.g. in your `AGENTS.md` or `CLAUDE.md`:

   ```
   When your changes are ready for review, open a pull request in Piccolo:
   piccolo pr create --title "<title>" "<what changed and why, in Markdown>"
   ```

2. Select the pull request in Piccolo's sidebar.
3. Review the code as you would in a pull request review. Add general comments or target specific lines of code.
4. **Recommended (but optional):** Ask another independent agent for a review. Its comments appear next to yours.
5. Request the changes from your implementation agent. It addresses the comments. Push when you're happy, or go back to step 3 and iterate further.

## Supported agents

| Agent | Support |
| --- | --- |
| Claude Code (CLI) | ✅ Native |
| Claude desktop app | ✅ Native |
| Codex (CLI) | ✅ Native |
| Codex desktop app | ✅ Native |
| Gemini CLI | Via copy prompt |
| Cursor | Via copy prompt |
| GitHub Copilot | Via copy prompt |
| OpenCode | Via copy prompt |
| Goose | Via copy prompt |
| Cline | Via copy prompt |
| Amp | Via copy prompt |
| Junie | Via copy prompt |
| Qwen Code | Via copy prompt |
| Kimi CLI | Via copy prompt |

**Native:** Piccolo sends review and change requests straight to the running session.

**Via copy prompt:** Piccolo copies a prompt to paste into a session. The agent reads and answers comments with the `piccolo` command, so any agent that can run shell commands works, including ones not listed here.

An agent running outside a worktree (say, in the folder above your repositories) shows up with the worktree's sessions once it has run a `piccolo` command on it, such as `piccolo -C <worktree> pr create`.

## Pull requests

Everything in Piccolo is a pull request. The sidebar lists:

- **Local**: pull requests agents opened on this computer with `piccolo pr create`, for branches checked out in a worktree. They never go to GitHub. Once the branch has a pull request on GitHub, that one is listed instead (under Added, unless another list has it).
- **Your pull requests**: the ones you opened on GitHub.
- **Review requested**: asking for your review by name (not through a team).
- **Involved**: assigned to you, or ones you commented on or reviewed.
- **Prototypes**: any of the above labelled `prototype`.
- **Added**: pull requests you added with the + at the top (or A), by words of the title, `repo 123`, or a link.

A pull request has two tabs:

- **Overview** is a local pull request's description, which you can edit, or GitHub's: whether it can merge, CI and failed tests, previews, reviews and comments. What you do here (edit the title or description, add labels, comment, reply, resolve, react, merge, update the branch, rerun jobs) happens on GitHub. Next to the labels, the repository's most used ones are a click away.
- **Files changed** is Piccolo's review of the branch's worktree. Comments there stay on your computer, for you and your agents, and never go to GitHub. A pull request that isn't checked out shows its diff to read, with a button to check it out: Piccolo fetches the branch and creates its worktree.

A local pull request opens on Overview, as a GitHub one does. **Create on GitHub** in its header pushes the branch and opens it there as a draft, with the same title and description. Once its branch has a pull request on GitHub, however it was made, the local one is closed and the GitHub one is listed with the others. An agent changes it with `piccolo pr edit`, and `piccolo pr close` closes it; you can do both from its header.

### Repositories and worktrees

Piccolo looks for worktrees in the repositories where agents opened local pull requests, and in ones you add. Checking out a GitHub pull request in a repository it doesn't know yet asks for your clone.

**File > Clean Up Worktrees…** (⇧⌘K, or the broom at the top of the sidebar) lists every worktree with where its pull request stands, and deletes the ones you're done with; **Delete merged or closed** deletes all whose pull request was merged or closed at once, except those with uncommitted changes. The branches stay. Add a repository there too.

Piccolo reads GitHub with the [GitHub CLI](https://cli.github.com) and the account it's signed in to (`gh auth login`). It refreshes when you come back to it, and with ⌥⌘R; it sends a notification when someone comments on a listed pull request, answers you or mentions you. On a pull request, F switches tabs, O opens it on GitHub and D dismisses it from the list; J / K move through the list.

## Opening pull requests from other apps

Other apps can show a GitHub pull request's code in Piccolo with a link:

```
piccolo://pull?url=<pull request URL, URL-encoded>
```

For example `open 'piccolo://pull?url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F123'`. Only `https://github.com/<owner>/<repo>/pull/<number>` URLs are opened; other links are ignored.

Piccolo comes to the front, finds the repository among the ones it knows by its GitHub remote (any remote, HTTPS or SSH), and shows the pull request, whose Files changed is the review of the worktree with its branch. Without one, it fetches the branch and creates the worktree. A pull request from a fork is checked out as a local branch `pr/<number>`, with no upstream to push to. It needs the [GitHub CLI](https://cli.github.com) (`gh`), signed in. Piccolo never commits or pushes on its own.
