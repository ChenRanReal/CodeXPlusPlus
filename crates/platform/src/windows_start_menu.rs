use std::env;
use std::io;
use std::path::{Path, PathBuf};

use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree, IPersistFile, STGM_READ,
};
use windows::Win32::UI::Shell::{
    FOLDERID_Programs, IShellLinkW, KF_FLAG_DEFAULT, SHCNE_DELETE, SHCNF_PATHW, SHChangeNotify,
    SHGetKnownFolderPath, ShellLink,
};
use windows::core::{Interface, PCWSTR, PWSTR};

use super::PlatformError;
use super::process::{is_windows_store_desktop_path, windows_executable_key};
use super::windows_taskbar::{ComApartment, wide_null};

const STORE_DESKTOP_SHORTCUT_NAMES: [&str; 2] = ["ChatGPT.lnk", "Codex.lnk"];
const MAX_SHORTCUT_TEXT_UNITS: usize = 4096;

/// Removes Start Menu shortcuts auto-created by an unpackaged Windows Store
/// Codex Desktop process (for example, when Electron registers Win32 toast
/// notifications under `--windows-direct`). The Microsoft Store package already
/// owns its Start Menu tile, so this `.lnk` produces a duplicate ChatGPT icon.
pub fn remove_redundant_store_start_menu_shortcuts() -> Result<usize, PlatformError> {
    let Some(programs_directory) = user_start_menu_programs_directory() else {
        return Ok(0);
    };
    remove_redundant_store_start_menu_shortcuts_in(&programs_directory)
}

fn remove_redundant_store_start_menu_shortcuts_in(
    programs_directory: &Path,
) -> Result<usize, PlatformError> {
    let candidates = STORE_DESKTOP_SHORTCUT_NAMES
        .iter()
        .map(|name| programs_directory.join(name))
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    if candidates.is_empty() {
        return Ok(0);
    }

    let _apartment = ComApartment::initialize()?;
    let mut removed = 0;
    for path in candidates {
        if !is_redundant_store_desktop_shortcut(&path)? {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {
                notify_shell_file_deleted(&path);
                removed += 1;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(PlatformError::Io(error)),
        }
    }
    Ok(removed)
}

fn user_start_menu_programs_directory() -> Option<PathBuf> {
    if let Some(directory) = known_programs_directory() {
        return Some(directory);
    }
    env::var_os("APPDATA")
        .map(|appdata| PathBuf::from(appdata).join(r"Microsoft\Windows\Start Menu\Programs"))
}

fn known_programs_directory() -> Option<PathBuf> {
    let pointer: PWSTR =
        unsafe { SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None) }.ok()?;
    let result = if pointer.0.is_null() {
        None
    } else {
        let mut length = 0;
        unsafe {
            while *pointer.0.add(length) != 0 {
                length += 1;
            }
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(pointer.0, length));
            (!text.is_empty()).then(|| PathBuf::from(text))
        }
    };
    unsafe { CoTaskMemFree(Some(pointer.0.cast())) };
    result
}

fn is_redundant_store_desktop_shortcut(path: &Path) -> Result<bool, PlatformError> {
    let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }
        .map_err(|error| windows_error("cannot create shell link reader", error))?;
    let persist: IPersistFile = link
        .cast()
        .map_err(|error| windows_error("cannot open shell link file interface", error))?;
    let wide_path = wide_null(&path.to_string_lossy());
    if let Err(error) = unsafe { persist.Load(PCWSTR(wide_path.as_ptr()), STGM_READ) } {
        if error.code() == ERROR_FILE_NOT_FOUND.to_hresult() {
            return Ok(false);
        }
        return Err(windows_error("cannot load Start Menu shortcut", error));
    }

    let target = shortcut_target_path(&link)?;
    let target_key = windows_executable_key(Path::new(&target));
    if !is_store_codex_desktop_shortcut_target(&target_key) {
        return Ok(false);
    }

    let arguments = shortcut_arguments(&link)?;
    if !arguments.trim().is_empty() {
        return Ok(false);
    }

    // The Store package already owns its Start Menu tile. Any unpackaged
    // shortcut that starts the same executable without extra arguments is the
    // duplicate this cleanup exists for; its AppUserModelID is not reliable
    // enough to distinguish an auto-generated shortcut from the package entry.
    Ok(true)
}

fn shortcut_target_path(link: &IShellLinkW) -> Result<String, PlatformError> {
    let mut buffer = vec![0u16; MAX_SHORTCUT_TEXT_UNITS];
    unsafe { link.GetPath(&mut buffer, std::ptr::null_mut(), 0) }
        .map_err(|error| windows_error("cannot read shortcut target path", error))?;
    Ok(utf16_until_nul(&buffer))
}

fn shortcut_arguments(link: &IShellLinkW) -> Result<String, PlatformError> {
    let mut buffer = vec![0u16; MAX_SHORTCUT_TEXT_UNITS];
    unsafe { link.GetArguments(&mut buffer) }
        .map_err(|error| windows_error("cannot read shortcut arguments", error))?;
    Ok(utf16_until_nul(&buffer))
}

fn notify_shell_file_deleted(path: &Path) {
    let wide_path = wide_null(&path.to_string_lossy());
    unsafe {
        SHChangeNotify(
            SHCNE_DELETE,
            SHCNF_PATHW,
            Some(wide_path.as_ptr().cast()),
            None,
        );
    }
}

fn is_store_codex_desktop_shortcut_target(key: &str) -> bool {
    is_windows_store_desktop_path(key)
        || (key.contains("\\windowsapps\\openai.codex_") && key.ends_with("\\app\\codex.exe"))
}

fn utf16_until_nul(buffer: &[u16]) -> String {
    let length = buffer
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..length])
}

fn windows_error(context: &str, error: windows::core::Error) -> PlatformError {
    PlatformError::Invalid(format!("{context}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::mem::size_of;
    use std::sync::atomic::{AtomicU64, Ordering};

    use windows::Win32::System::Com::CoTaskMemAlloc;
    use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PropVariantClear};
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;

    use crate::windows_taskbar::{APP_USER_MODEL_ID, property_key};

    fn temp_directory(label: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let directory = env::temp_dir().join(format!(
            "codexhost-start-menu-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("create temp directory");
        directory
    }

    fn write_test_shortcut(
        shortcut_path: &Path,
        target: &Path,
        arguments: &str,
        aumid: Option<&str>,
    ) {
        let _apartment = ComApartment::initialize().expect("initialize COM");
        let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }
            .expect("create ShellLink");
        let target_wide = wide_null(&target.to_string_lossy());
        unsafe { link.SetPath(PCWSTR(target_wide.as_ptr())) }.expect("set shortcut path");
        if !arguments.is_empty() {
            let args_wide = wide_null(arguments);
            unsafe { link.SetArguments(PCWSTR(args_wide.as_ptr())) }.expect("set shortcut args");
        }
        if let Some(aumid) = aumid {
            let store: IPropertyStore = link.cast().expect("open property store");
            let key = property_key(APP_USER_MODEL_ID);
            let wide = wide_null(aumid);
            let bytes = wide.len() * size_of::<u16>();
            let pointer = unsafe { CoTaskMemAlloc(bytes) }.cast::<u16>();
            assert!(!pointer.is_null());
            unsafe { std::ptr::copy_nonoverlapping(wide.as_ptr(), pointer, wide.len()) };
            let mut value = PROPVARIANT::default();
            unsafe {
                let inner = &mut value.Anonymous.Anonymous;
                inner.vt = VT_LPWSTR;
                inner.Anonymous.pwszVal = PWSTR(pointer);
                store.SetValue(&key, &value).expect("set AUMID");
                PropVariantClear(&mut value).ok();
                store.Commit().expect("commit property store");
            }
        }
        let persist: IPersistFile = link.cast().expect("open IPersistFile");
        let shortcut_wide = wide_null(&shortcut_path.to_string_lossy());
        unsafe { persist.Save(PCWSTR(shortcut_wide.as_ptr()), true) }.expect("save shortcut");
    }

    #[test]
    fn removes_auto_generated_store_chatgpt_shortcut_and_keeps_unrelated_shortcuts() {
        let root = temp_directory("cleanup");
        let programs = root.join("Programs");
        std::fs::create_dir_all(&programs).unwrap();

        let store_exe = root
            .join("WindowsApps")
            .join("OpenAI.Codex_26.1123.12889.0_x64__2p2nqsd0c76g0")
            .join("app")
            .join("ChatGPT.exe");
        std::fs::create_dir_all(store_exe.parent().unwrap()).unwrap();
        std::fs::write(&store_exe, b"stub").unwrap();

        let portable_exe = root.join("portable").join("ChatGPT.exe");
        std::fs::create_dir_all(portable_exe.parent().unwrap()).unwrap();
        std::fs::write(&portable_exe, b"stub").unwrap();

        let auto_shortcut = programs.join("ChatGPT.lnk");
        write_test_shortcut(&auto_shortcut, &store_exe, "", Some("com.openai.codex"));

        let custom_codex_plus = programs.join("CodeX++.lnk");
        write_test_shortcut(
            &custom_codex_plus,
            &portable_exe,
            "",
            Some("ChenRan.CodeXPlusPlus.Desktop"),
        );

        let removed =
            remove_redundant_store_start_menu_shortcuts_in(&programs).expect("cleanup shortcuts");
        assert_eq!(removed, 1);
        assert!(!auto_shortcut.exists());
        assert!(custom_codex_plus.exists());

        // A second pass is a no-op when no candidate files exist.
        assert_eq!(
            remove_redundant_store_start_menu_shortcuts_in(&programs).expect("second cleanup"),
            0
        );

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn removes_store_shortcuts_without_arguments_but_preserves_custom_entries() {
        let root = temp_directory("preserve");
        let store_exe = root
            .join("WindowsApps")
            .join("OpenAI.Codex_26.1123.12889.0_x64__2p2nqsd0c76g0")
            .join("app")
            .join("ChatGPT.exe");
        std::fs::create_dir_all(store_exe.parent().unwrap()).unwrap();
        std::fs::write(&store_exe, b"stub").unwrap();

        let portable_exe = root.join("portable").join("ChatGPT.exe");
        std::fs::create_dir_all(portable_exe.parent().unwrap()).unwrap();
        std::fs::write(&portable_exe, b"stub").unwrap();

        for (case, target, args, aumid, removed_expectation) in [
            ("missing-aumid", &store_exe, "", None, true),
            (
                "other-aumid",
                &store_exe,
                "",
                Some("com.example.other"),
                true,
            ),
            (
                "custom-args",
                &store_exe,
                "--profile=dev",
                Some("com.openai.codex"),
                false,
            ),
            (
                "portable-target",
                &portable_exe,
                "",
                Some("com.openai.codex"),
                false,
            ),
        ] {
            let programs = root.join(case);
            std::fs::create_dir_all(&programs).unwrap();
            let shortcut = programs.join("ChatGPT.lnk");
            write_test_shortcut(&shortcut, target, args, aumid);

            let removed = remove_redundant_store_start_menu_shortcuts_in(&programs)
                .expect("inspect shortcut");
            assert_eq!(
                removed,
                usize::from(removed_expectation),
                "case {case} removal mismatch"
            );
            assert_eq!(
                shortcut.exists(),
                !removed_expectation,
                "case {case} file state mismatch"
            );
        }

        std::fs::remove_dir_all(&root).unwrap();
    }
}
