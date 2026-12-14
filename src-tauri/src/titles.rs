//! Names for the work on a branch that read like a title, to open agent prompts with (agents
//! name a new session after its first message): its local pull request's title, or one made from
//! the branch. Like comments, a name follows the branch, or with a detached HEAD the worktree.

use crate::comments::{Store, Target};
use crate::git::Result;
use std::path::Path;

/// Drops the names given to worktrees by hand, which nothing reads any more.
pub(crate) const SCHEMA: &str = "DROP TABLE IF EXISTS titles;";

/// The work on `target` named like a title, after its branch without prefixes like `codex/`, or
/// with a detached HEAD after its worktree folder without the repository's name: `Dispatch cmdk
/// search` for `codex/dispatch-cmdk-search` or the folder `web-apps.dispatch-cmdk-search`.
pub fn auto_title(target: &Target) -> String {
    let folder = |path: &str| Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let name = match &target.branch {
        Some(branch) => branch.rsplit('/').next().unwrap_or(branch).to_string(),
        None => {
            let worktree = folder(&target.worktree);
            worktree.strip_prefix(&format!("{}.", folder(&target.repo))).map_or(worktree.clone(), str::to_string)
        }
    };
    let words = name.split(['-', '_']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let mut chars = words.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or(name)
}

impl Store {
    /// The name of the work on `target`: its local pull request's title, or else [`auto_title`].
    pub fn title(&self, target: &Target) -> Result<String> {
        if let Some(pull) = self.local_pull(target)? {
            return Ok(pull.title);
        }
        Ok(auto_title(target))
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::comments::tests::fixture;

    fn target(branch: Option<&str>, worktree: &str) -> Target {
        Target { repo: "/src/web-apps".into(), branch: branch.map(str::to_string), worktree: worktree.into() }
    }

    #[test]
    fn titles_the_work_after_the_branch_or_worktree() {
        assert_eq!(auto_title(&target(Some("codex/dispatch-cmdk-search"), "/src/x")), "Dispatch cmdk search");
        assert_eq!(auto_title(&target(Some("fix_login--redirect"), "/src/x")), "Fix login redirect");
        assert_eq!(auto_title(&target(Some("main"), "/src/web-apps")), "Main");
        assert_eq!(auto_title(&target(None, "/src/web-apps.dispatch-cmdk-search")), "Dispatch cmdk search");
        assert_eq!(auto_title(&target(Some("feat/---"), "/src/x")), "---");
    }

    #[test]
    fn titles_the_work_after_its_pull_request() {
        let (root, _, store) = fixture("titles");
        let feat = target(Some("feat/x"), "/src/a");
        assert_eq!(store.title(&feat).unwrap(), "X");
        store.create_local_pull(&feat, "Command menu search", "", None, None).unwrap();
        // It follows the branch to any worktree.
        assert_eq!(store.title(&target(Some("feat/x"), "/src/b")).unwrap(), "Command menu search");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
