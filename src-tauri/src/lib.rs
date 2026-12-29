pub mod cli;
mod comments;
mod context;
mod git;
mod github;
mod imports;
mod links;
mod local_pulls;
mod menu;
mod navigate;
mod programs;
mod pulls;
mod repos;
mod requests;
mod sessions;
mod titles;
mod updates;
mod watch;
mod webview;
mod worktrunk;

use repos::Repos;
use tauri::Manager;
use updates::Updates;
use watch::Watchers;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First, so that opening the app again (or a link to it) reaches the running one.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| links::show_window(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(Updates::default())
        .manage(links::PendingLinks::default())
        .setup(|app| {
            menu::install(app)?;
            links::listen(app);
            webview::render_at_display_rate(app);
            let handle = app.handle();
            let repos = Repos::load(handle);
            let watchers = Watchers::default();
            for path in repos::known_paths(&repos.paths()) {
                watchers.watch(handle, &path);
            }
            watchers.watch_comments(handle);
            watchers.watch_sessions(handle);
            app.manage(repos);
            app.manage(watchers);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            repos::list_repos,
            repos::add_repo,
            repos::worktree_merged,
            local_pulls::list_local_pulls,
            local_pulls::edit_local_pull,
            local_pulls::set_local_pull_closed,
            local_pulls::create_github_pull,
            pulls::pull_requests,
            links::take_pull_links,
            links::open_pull,
            links::github_repo_path,
            repos::changed_files,
            repos::diff_patch,
            repos::commits,
            repos::remove_worktree,
            repos::push_worktree,
            repos::switch_to_default,
            repos::file_versions,
            comments::list_threads,
            comments::add_thread,
            comments::add_general_thread,
            comments::reply_thread,
            comments::edit_comment,
            comments::set_thumbs_up,
            comments::mark_comments_read,
            comments::set_thread_resolved,
            comments::set_thread_dismissed,
            comments::delete_comment,
            comments::attachment_data,
            sessions::list_sessions,
            sessions::session_activity,
            requests::send_comments,
            requests::copy_prompt,
            requests::request_review,
            requests::request_description,
            requests::stop_request,
            navigate::find_symbol,
            navigate::file_text,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            worktrunk::worktrunk_status,
            worktrunk::install_worktrunk,
            github::github_query,
            github::github_mutation,
            github::github_rest,
            github::github_job_log,
            github::github_rerun_job,
            github::github_rerun_failed,
            github::github_merge_async,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
