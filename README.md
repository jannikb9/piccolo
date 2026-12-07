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
- Advanced local review features (e.g. hide import statements, see function definitions, etc.)
- See all agent sessions working on a worktree
- Request changes and reviews from connected agents **with one click**
- Understand how agents collaborate through code comments
- Follow your GitHub pull requests: checks, reviews, previews and the conversation, with notifications when someone comments

## Getting started

1. Add a repository.
2. Select a branch or worktree with code changes.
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

### Agents that create worktrees

An agent running outside a worktree (say, in the folder above your repositories) shows up in Piccolo's sessions list once it has run any `piccolo` command on that worktree. To connect it as soon as it creates one with [Worktrunk](https://worktrunk.dev), add a hook to `~/.config/worktrunk/config.toml`:

```toml
post-switch = "piccolo -C '{{ worktree_path }}' connect"
```

`piccolo connect` does nothing except tell Piccolo which session works on the worktree, and does nothing when run outside an agent session.

## Pull requests

The sidebar has two tabs: **Worktrees**, the worktrees of the repositories you added, and **Pull requests**, the open pull requests on GitHub that matter to you:

- **Your pull requests**: the ones you opened.
- **Review requested**: asking for your review by name (not through a team).
- **Involved**: assigned to you, or ones you commented on or reviewed.
- **Prototypes**: any of the above labelled `prototype`.
- **Added**: pull requests you added with the + at the top (or A), by words of the title, `repo 123`, or a link.

A pull request has two tabs:

- **Conversation** is GitHub's: whether it can merge, CI and failed tests, previews, reviews and comments. What you do here (comment, reply, resolve, react, merge, update the branch, rerun jobs) happens on GitHub.
- **Files changed** is Piccolo's review of the branch's worktree. Comments there stay on your computer, for you and your agents, and never go to GitHub. A pull request that isn't checked out shows its diff to read, with a button to check it out: Piccolo fetches the branch and creates its worktree.

On the Worktrees tab, a worktree whose branch has a pull request opens it on Files changed.

Piccolo reads GitHub with the [GitHub CLI](https://cli.github.com) and the account it's signed in to (`gh auth login`). It refreshes when you come back to it, and with ⌥⌘R; it sends a notification when someone comments on a listed pull request, answers you or mentions you. On a pull request, F switches tabs, O opens it on GitHub and D dismisses it from the list; on the Pull requests tab, J / K move through the list.

## Opening pull requests from other apps

Other apps can show a GitHub pull request's code in Piccolo with a link:

```
piccolo://pull?url=<pull request URL, URL-encoded>
```

For example `open 'piccolo://pull?url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F123'`. Only `https://github.com/<owner>/<repo>/pull/<number>` URLs are opened; other links are ignored.

Piccolo comes to the front, finds the repository among the ones you added by its GitHub remote (any remote, HTTPS or SSH), and selects the worktree with the pull request's branch, which opens on the pull request's Files changed. Without one, it fetches the branch and creates the worktree, the same way the branch picker does. A pull request from a fork is checked out as a local branch `pr/<number>`, with no upstream to push to. It needs the [GitHub CLI](https://cli.github.com) (`gh`), signed in. Piccolo never commits or pushes on its own.
