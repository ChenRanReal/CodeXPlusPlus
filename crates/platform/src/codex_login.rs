//! Whether official Codex Desktop is registered to start at login.
//!
//! CodeX++ startup opens this install. Codex's own login item starts another
//! Desktop outside it, so the two conflict.

#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
#[path = "codex_login_windows.rs"]
mod windows;

pub const OFFICIAL_CODEX_LOGIN_CONFLICT: &str = "Codex Desktop is set to start at login. Turn that off before enabling CodeX++ startup, or both start at login and conflict.";

pub fn official_codex_login_enabled() -> bool {
    platform_enabled()
}

#[cfg(target_os = "windows")]
fn platform_enabled() -> bool {
    windows::enabled()
}

#[cfg(target_os = "macos")]
fn platform_enabled() -> bool {
    let Ok(home) = home_dir() else {
        return false;
    };
    directory_has_match(
        &home.join("Library/LaunchAgents"),
        plist_starts_codex_desktop,
    )
}

#[cfg(target_os = "linux")]
fn platform_enabled() -> bool {
    let Some(config) = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".config")))
    else {
        return false;
    };
    directory_has_match(&config.join("autostart"), |name, content| {
        name.ends_with(".desktop") && desktop_entry_launches_codex(content)
    })
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn platform_enabled() -> bool {
    false
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn home_dir() -> Result<PathBuf, ()> {
    std::env::var_os("HOME").map(PathBuf::from).ok_or(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn directory_has_match(directory: &Path, matches: impl Fn(&str, &str) -> bool) -> bool {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return false;
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        if matches(&name, &content) {
            return true;
        }
    }
    false
}

#[cfg(any(target_os = "macos", test))]
fn plist_starts_codex_desktop(file_name: &str, content: &str) -> bool {
    if file_name == "ai.bytepioneer.codexplus.autostart.plist"
        || file_name == "ai.bytepioneer.codexplus.app.plist"
    {
        return false;
    }
    if !plist_flag_true(content, "RunAtLoad") {
        return false;
    }
    let lower = content.to_ascii_lowercase();
    lower.contains("com.openai.codex")
        || lower.contains("chatgpt.app")
        || lower.contains("codex.app/")
        || lower.contains("codex.app<")
}

#[cfg(any(target_os = "macos", test))]
fn plist_flag_true(content: &str, key: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    let marker = format!("<key>{key}</key>").to_ascii_lowercase();
    let Some(index) = lower.find(&marker) else {
        return false;
    };
    lower[index + marker.len()..]
        .trim_start()
        .starts_with("<true")
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn desktop_entry_launches_codex(content: &str) -> bool {
    let mut exec = None;
    let mut disabled = false;
    for line in content.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        if key.eq_ignore_ascii_case("Exec") {
            exec = Some(value.to_ascii_lowercase());
        } else if key.eq_ignore_ascii_case("Hidden") && value.eq_ignore_ascii_case("true") {
            disabled = true;
        } else if key.eq_ignore_ascii_case("X-GNOME-Autostart-enabled")
            && value.eq_ignore_ascii_case("false")
        {
            disabled = true;
        }
    }
    if disabled {
        return false;
    }
    let Some(exec) = exec else {
        return false;
    };
    if exec.contains("codexplus") {
        return false;
    }
    exec.contains("chatgpt") || exec.contains("com.openai.codex") || exec_basename_is_codex(&exec)
}

#[cfg(any(target_os = "linux", test))]
fn exec_basename_is_codex(exec: &str) -> bool {
    let program = exec.split_whitespace().next().unwrap_or(exec);
    let program = program.trim_matches('"');
    matches!(
        program.rsplit(['/', '\\']).next(),
        Some("codex" | "codex.exe")
    )
}

/// StartupTaskState: Enabled = 2, EnabledByPolicy = 4.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn startup_task_state_enabled(state: u32) -> bool {
    matches!(state, 2 | 4)
}

/// Missing StartupApproved data means the Run entry is still active.
/// First byte 2 is enabled; 1 and 3 are disabled.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn startup_approved_enabled(bytes: Option<&[u8]>) -> bool {
    match bytes {
        None => true,
        Some(bytes) => bytes.first() == Some(&2),
    }
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn run_value_launches_codex_desktop(name: &str, command: &str) -> bool {
    if name.eq_ignore_ascii_case("codexplus") || name.eq_ignore_ascii_case("codexplus-app") {
        return false;
    }
    let command = command.to_ascii_lowercase();
    if command.contains("codexplus") {
        return false;
    }
    command.contains("chatgpt.exe")
        || (command.contains("openai.codex_") && command.contains("!app"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_does_not_panic() {
        let _ = official_codex_login_enabled();
    }

    #[test]
    fn startup_task_only_counts_enabled_states() {
        assert!(!startup_task_state_enabled(0));
        assert!(!startup_task_state_enabled(1));
        assert!(startup_task_state_enabled(2));
        assert!(!startup_task_state_enabled(3));
        assert!(startup_task_state_enabled(4));
    }

    #[test]
    fn startup_approved_treats_a_missing_override_as_enabled() {
        assert!(startup_approved_enabled(None));
        assert!(startup_approved_enabled(Some(&[2, 0, 0, 0])));
        assert!(!startup_approved_enabled(Some(&[1, 0, 0, 0])));
        assert!(!startup_approved_enabled(Some(&[3, 0, 0, 0])));
        assert!(!startup_approved_enabled(Some(&[])));
    }

    #[test]
    fn run_entries_ignore_codexplus_and_match_codex_desktop() {
        assert!(!run_value_launches_codex_desktop(
            "codexplus",
            r"C:\codexplus\bin\codexplus-start.exe"
        ));
        assert!(!run_value_launches_codex_desktop(
            "codexplus-app",
            r"C:\codexplus\bin\codexplus-start.exe"
        ));
        assert!(run_value_launches_codex_desktop(
            "ChatGPT",
            r#""C:\Program Files\WindowsApps\OpenAI.Codex_1.0_x64__pub\app\ChatGPT.exe""#
        ));
        assert!(run_value_launches_codex_desktop(
            "Codex",
            r"explorer.exe shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App"
        ));
        assert!(!run_value_launches_codex_desktop(
            "OneDrive",
            r#""C:\Program Files\Microsoft OneDrive\OneDrive.exe""#
        ));
    }

    #[test]
    fn login_plists_require_run_at_load_and_skip_codexplus() {
        let codex = "\
<key>Label</key><string>com.openai.codex</string>
<key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/Applications/ChatGPT.app/Contents/MacOS/ChatGPT</string></array>";
        assert!(plist_starts_codex_desktop("com.openai.codex.plist", codex));
        assert!(!plist_starts_codex_desktop(
            "ai.bytepioneer.codexplus.app.plist",
            codex
        ));
        assert!(!plist_starts_codex_desktop(
            "com.openai.codex.plist",
            "<key>RunAtLoad</key><false/><string>com.openai.codex</string>"
        ));
    }

    #[test]
    fn desktop_entries_skip_hidden_and_codexplus_commands() {
        assert!(desktop_entry_launches_codex(
            "[Desktop Entry]\nExec=/usr/bin/chatgpt\n"
        ));
        assert!(desktop_entry_launches_codex(
            "[Desktop Entry]\nExec=\"/opt/codex\"\n"
        ));
        assert!(!desktop_entry_launches_codex(
            "[Desktop Entry]\nExec=/usr/bin/codexplus\n"
        ));
        assert!(!desktop_entry_launches_codex(
            "[Desktop Entry]\nHidden=true\nExec=/usr/bin/chatgpt\n"
        ));
        assert!(!desktop_entry_launches_codex(
            "[Desktop Entry]\nX-GNOME-Autostart-enabled=false\nExec=/usr/bin/chatgpt\n"
        ));
    }
}
