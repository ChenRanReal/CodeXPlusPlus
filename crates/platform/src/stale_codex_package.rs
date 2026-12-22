//! Processes left behind when a Windows Store Codex package is replaced.
//!
//! The previous install directory is removed while `codex.exe` and other
//! package binaries can still be running. Windows then refuses to create the
//! new package's desktop AppX container (`0x80070020`) and
//! `ActivateApplication` reports that failure as `0x800704C7`.

use std::path::Path;

#[cfg(target_os = "windows")]
use std::path::PathBuf;

#[cfg(target_os = "windows")]
use crate::{PlatformError, windows_process};

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StalePackageProcess {
    pub id: u32,
    pub parent_id: u32,
    pub executable: PathBuf,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StaleCodexPackageScan {
    pub processes: Vec<StalePackageProcess>,
    pub parents: Vec<(u32, u32)>,
}

fn normalize_windows_path(path: &Path) -> String {
    let mut text = path.to_string_lossy().replace('/', "\\");
    if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
        text = format!("\\\\{rest}");
    } else if let Some(rest) = text.strip_prefix("\\\\?\\") {
        text = rest.to_string();
    }
    while text.len() > 3 && text.ends_with('\\') {
        text.pop();
    }
    text.to_lowercase()
}

fn windowsapps_codex_package_root(normalized: &str) -> Option<&str> {
    let marker = "\\windowsapps\\openai.codex_";
    let index = normalized.find(marker)?;
    let name_start = index + "\\windowsapps\\".len();
    let rest = normalized.get(name_start..)?;
    let name_len = rest.find('\\').unwrap_or(rest.len());
    if !rest[..name_len].starts_with("openai.codex_") {
        return None;
    }
    Some(&normalized[..name_start + name_len])
}

/// An image from `WindowsApps\OpenAI.Codex_<other version>`, not the package
/// that is registered now. Cache copies and other Codex binaries are ignored.
pub fn is_stale_codex_package_image(image: &Path, current_install_root: &Path) -> bool {
    let image = normalize_windows_path(image);
    let Some(package_root) = windowsapps_codex_package_root(&image) else {
        return false;
    };
    let current = normalize_windows_path(current_install_root);
    match windowsapps_codex_package_root(&current) {
        Some(current_root) => package_root != current_root,
        None => true,
    }
}

/// Walks parent links, including `process_id` itself, up to `ancestors`.
pub fn process_has_ancestor(process_id: u32, ancestors: &[u32], parents: &[(u32, u32)]) -> bool {
    let mut current = process_id;
    for _ in 0..64 {
        if ancestors.contains(&current) {
            return true;
        }
        let Some((_, parent)) = parents.iter().find(|(id, _)| *id == current) else {
            return false;
        };
        if *parent == 0 || *parent == current {
            return false;
        }
        current = *parent;
    }
    false
}

#[cfg(target_os = "windows")]
fn may_lock_codex_package(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name == "chatgpt.exe" || name.starts_with("codex")
}

#[cfg(target_os = "windows")]
pub fn stale_codex_package_processes(
    current_install_root: &Path,
) -> Result<StaleCodexPackageScan, PlatformError> {
    let entries = windows_process::process_entries().map_err(|error| {
        PlatformError::Io(std::io::Error::new(
            error.kind(),
            format!("enumerate processes while looking for a replaced Codex package: {error}"),
        ))
    })?;
    let parents = entries
        .iter()
        .map(|entry| (entry.id, entry.parent_id))
        .collect();
    let mut processes = Vec::new();
    for entry in entries {
        if !may_lock_codex_package(&entry.executable_file_name()) {
            continue;
        }
        let Ok(executable) = windows_process::process_image_path(entry.id) else {
            continue;
        };
        if is_stale_codex_package_image(&executable, current_install_root) {
            processes.push(StalePackageProcess {
                id: entry.id,
                parent_id: entry.parent_id,
                executable,
            });
        }
    }
    Ok(StaleCodexPackageScan { processes, parents })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{is_stale_codex_package_image, process_has_ancestor};

    const CURRENT: &str =
        r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0";
    const PREVIOUS_CLI: &str = r"\\?\C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.2500.0_x64__2p2nqsd0c76g0\app\resources\codex.exe";

    #[test]
    fn previous_package_image_is_stale_after_an_update() {
        assert!(is_stale_codex_package_image(
            Path::new(PREVIOUS_CLI),
            Path::new(CURRENT),
        ));
        assert!(is_stale_codex_package_image(
            Path::new(
                r"C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.2500.0_x64__2p2nqsd0c76g0\app\resources\codex-code-mode-host.exe"
            ),
            Path::new(CURRENT),
        ));
    }

    #[test]
    fn current_package_cache_and_unrelated_codex_binaries_are_kept() {
        let current = Path::new(CURRENT);
        assert!(!is_stale_codex_package_image(
            Path::new(
                r"\\?\C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0\app\resources\codex.exe"
            ),
            current,
        ));
        assert!(!is_stale_codex_package_image(
            Path::new(r"C:\Users\me\AppData\Local\OpenAI\Codex\bin\codex.exe"),
            current,
        ));
        assert!(!is_stale_codex_package_image(
            Path::new(
                r"C:\Users\me\.codex\plugins\cache\openai-bundled\chrome\latest\extension-host\windows\x64\extension-host.exe"
            ),
            current,
        ));
        assert!(!is_stale_codex_package_image(
            Path::new(r"D:\Project\Codex++\target\debug\codexplus.exe"),
            current,
        ));
    }

    #[test]
    fn shared_host_ancestor_selects_only_its_own_package_processes() {
        let parents = [
            (11688, 38664),
            (38664, 36944),
            (36944, 38336),
            (49248, 11688),
            (49388, 1776),
        ];
        assert!(process_has_ancestor(11688, &[38664], &parents));
        assert!(process_has_ancestor(49248, &[38664], &parents));
        assert!(!process_has_ancestor(49388, &[38664], &parents));
        assert!(!process_has_ancestor(11688, &[111], &parents));
    }
}
