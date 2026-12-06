use std::env;
use std::io;
use std::path::{Path, PathBuf};

use std::mem::size_of;

use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PropVariantClear};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemAlloc, CoTaskMemFree, IPersistFile, STGM_READ,
    STGM_READWRITE,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    FOLDERID_Programs, IShellLinkW, KF_FLAG_DEFAULT, SHCNE_DELETE, SHCNE_UPDATEITEM, SHCNF_PATHW,
    SHChangeNotify, SHGetKnownFolderPath, ShellLink,
};
use windows::core::{Interface, PCWSTR, PWSTR};

use super::PlatformError;
use super::process::{is_windows_store_desktop_path, windows_executable_key};
use super::windows_taskbar::APP_USER_MODEL_ID;
use super::windows_taskbar::{ComApartment, TaskbarIdentity, path_text, property_key, wide_null};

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

const LAUNCHER_SHORTCUT_NAME: &str = "CodeX++.lnk";

/// Points the CodeX++ Start Menu shortcut and a raw Codex taskbar pin at the
/// CodeX++ icon. Pinning the managed Desktop before its window identity is set
/// stores ChatGPT's own icon; fixing the shortcut is what the taskbar shows.
pub fn align_codex_plus_shortcuts(
    desktop_executable: &Path,
    identity: &TaskbarIdentity,
) -> Result<(), PlatformError> {
    align_codex_plus_shortcuts_in(
        user_start_menu_programs_directory().as_deref(),
        user_pinned_taskbar_directory().as_deref(),
        desktop_executable,
        identity,
    )
}

fn align_codex_plus_shortcuts_in(
    programs_directory: Option<&Path>,
    pinned_directory: Option<&Path>,
    desktop_executable: &Path,
    identity: &TaskbarIdentity,
) -> Result<(), PlatformError> {
    let desktop_key = normalized_executable_key(desktop_executable);
    let launcher_shortcut =
        programs_directory.map(|directory| directory.join(LAUNCHER_SHORTCUT_NAME));
    let pinned = pinned_shortcut_paths(pinned_directory);
    if launcher_shortcut
        .as_ref()
        .is_none_or(|path| !path.is_file())
        && pinned.is_empty()
    {
        return Ok(());
    }

    let _apartment = ComApartment::initialize()?;
    if let Some(path) = launcher_shortcut.filter(|path| path.is_file()) {
        align_launcher_shortcut(&path, identity)?;
    }
    for path in pinned {
        align_pinned_desktop_shortcut(&path, &desktop_key, identity)?;
    }
    Ok(())
}

fn user_pinned_taskbar_directory() -> Option<PathBuf> {
    env::var_os("APPDATA").map(|appdata| {
        PathBuf::from(appdata).join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar")
    })
}

fn pinned_shortcut_paths(directory: Option<&Path>) -> Vec<PathBuf> {
    let Some(directory) = directory else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
        })
        .collect()
}

fn align_launcher_shortcut(path: &Path, identity: &TaskbarIdentity) -> Result<(), PlatformError> {
    let link = open_shortcut(path)?;
    let target = shortcut_target_path(&link)?;
    if !is_codexhost_launcher(&target) {
        return Ok(());
    }
    let changed = apply_icon_and_model(&link, identity)?;
    if changed {
        save_shortcut(&link, path)?;
    }
    Ok(())
}

fn align_pinned_desktop_shortcut(
    path: &Path,
    desktop_key: &str,
    identity: &TaskbarIdentity,
) -> Result<(), PlatformError> {
    let link = open_shortcut(path)?;
    let target = shortcut_target_path(&link)?;
    if normalized_executable_key(Path::new(&target)) != desktop_key {
        return Ok(());
    }
    if !shortcut_arguments(&link)?.trim().is_empty() {
        return Ok(());
    }
    let Some((executable, arguments)) = split_relaunch_command(&identity.relaunch_command) else {
        return Ok(());
    };
    let executable_wide = wide_null(&executable);
    unsafe { link.SetPath(PCWSTR(executable_wide.as_ptr())) }
        .map_err(|error| windows_error("cannot set pinned shortcut target", error))?;
    let arguments_wide = wide_null(&arguments);
    unsafe { link.SetArguments(PCWSTR(arguments_wide.as_ptr())) }
        .map_err(|error| windows_error("cannot set pinned shortcut arguments", error))?;
    let description = wide_null(&identity.display_name);
    unsafe { link.SetDescription(PCWSTR(description.as_ptr())) }
        .map_err(|error| windows_error("cannot set pinned shortcut description", error))?;
    apply_icon_and_model(&link, identity)?;
    save_shortcut(&link, path)
}

fn apply_icon_and_model(
    link: &IShellLinkW,
    identity: &TaskbarIdentity,
) -> Result<bool, PlatformError> {
    let icon = icon_file_from_resource(&identity.icon_resource);
    let (current_icon, current_index) = shortcut_icon(link)?;
    let current_model = shortcut_app_user_model_id(link)?;
    let icon_matches = current_index == 0
        && normalized_executable_key(Path::new(&current_icon))
            == normalized_executable_key(Path::new(icon));
    let model_matches = current_model == identity.app_user_model_id;
    if icon_matches && model_matches {
        return Ok(false);
    }
    let icon_wide = wide_null(icon);
    unsafe { link.SetIconLocation(PCWSTR(icon_wide.as_ptr()), 0) }
        .map_err(|error| windows_error("cannot set shortcut icon", error))?;
    set_shortcut_app_user_model_id(link, &identity.app_user_model_id)?;
    Ok(true)
}

fn open_shortcut(path: &Path) -> Result<IShellLinkW, PlatformError> {
    let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }
        .map_err(|error| windows_error("cannot create shell link reader", error))?;
    let persist: IPersistFile = link
        .cast()
        .map_err(|error| windows_error("cannot open shell link file interface", error))?;
    let wide_path = wide_null(&path.to_string_lossy());
    unsafe { persist.Load(PCWSTR(wide_path.as_ptr()), STGM_READWRITE) }
        .map_err(|error| windows_error("cannot load shortcut", error))?;
    Ok(link)
}

fn save_shortcut(link: &IShellLinkW, path: &Path) -> Result<(), PlatformError> {
    let persist: IPersistFile = link
        .cast()
        .map_err(|error| windows_error("cannot open shell link file interface", error))?;
    let wide_path = wide_null(&path.to_string_lossy());
    unsafe { persist.Save(PCWSTR(wide_path.as_ptr()), true) }
        .map_err(|error| windows_error("cannot save shortcut", error))?;
    notify_shell_item_updated(path);
    Ok(())
}

fn shortcut_icon(link: &IShellLinkW) -> Result<(String, i32), PlatformError> {
    let mut buffer = vec![0u16; MAX_SHORTCUT_TEXT_UNITS];
    let mut index = 0;
    unsafe { link.GetIconLocation(&mut buffer, &mut index) }
        .map_err(|error| windows_error("cannot read shortcut icon", error))?;
    Ok((utf16_until_nul(&buffer), index))
}

fn shortcut_app_user_model_id(link: &IShellLinkW) -> Result<String, PlatformError> {
    let store: IPropertyStore = link
        .cast()
        .map_err(|error| windows_error("cannot open shortcut properties", error))?;
    let key = property_key(APP_USER_MODEL_ID);
    let mut value = unsafe { store.GetValue(&key) }
        .map_err(|error| windows_error("cannot read shortcut AppUserModelID", error))?;
    let text = super::windows_taskbar::propvariant_string(&value).unwrap_or_default();
    unsafe {
        PropVariantClear(&mut value).ok();
    }
    Ok(text)
}

fn set_shortcut_app_user_model_id(link: &IShellLinkW, aumid: &str) -> Result<(), PlatformError> {
    let store: IPropertyStore = link
        .cast()
        .map_err(|error| windows_error("cannot open shortcut properties", error))?;
    let key = property_key(APP_USER_MODEL_ID);
    let wide = wide_null(aumid);
    let bytes = wide.len() * size_of::<u16>();
    let pointer = unsafe { CoTaskMemAlloc(bytes) }.cast::<u16>();
    if pointer.is_null() {
        return Err(PlatformError::Invalid(
            "cannot allocate shortcut AppUserModelID".into(),
        ));
    }
    unsafe { std::ptr::copy_nonoverlapping(wide.as_ptr(), pointer, wide.len()) };
    let mut value = PROPVARIANT::default();
    unsafe {
        let inner = &mut value.Anonymous.Anonymous;
        inner.vt = VT_LPWSTR;
        inner.Anonymous.pwszVal = PWSTR(pointer);
    }
    let result = unsafe { store.SetValue(&key, &value) };
    unsafe {
        PropVariantClear(&mut value).ok();
    }
    result.map_err(|error| windows_error("cannot set shortcut AppUserModelID", error))?;
    unsafe { store.Commit() }
        .map_err(|error| windows_error("cannot commit shortcut properties", error))
}

fn split_relaunch_command(command: &str) -> Option<(String, String)> {
    let command = command.trim();
    let (executable, arguments) = if let Some(rest) = command.strip_prefix('"') {
        let (executable, arguments) = rest.split_once('"')?;
        (executable, arguments.trim())
    } else {
        command.split_once(' ').unwrap_or((command, ""))
    };
    (!executable.is_empty()).then(|| (executable.to_owned(), arguments.to_owned()))
}

fn icon_file_from_resource(icon_resource: &str) -> &str {
    icon_resource
        .rsplit_once(',')
        .map(|(path, _index)| path)
        .unwrap_or(icon_resource)
}

fn is_codexhost_launcher(target: &str) -> bool {
    Path::new(target).file_name().is_some_and(|name| {
        name.eq_ignore_ascii_case("codexhost.exe")
            || name.eq_ignore_ascii_case("codexhost-start.exe")
    })
}

fn normalized_executable_key(path: &Path) -> String {
    windows_executable_key(Path::new(&path_text(path)))
}

fn notify_shell_item_updated(path: &Path) {
    let wide_path = wide_null(&path.to_string_lossy());
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW,
            Some(wide_path.as_ptr().cast()),
            None,
        );
    }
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

    use crate::windows_taskbar::{APP_USER_MODEL_ID, TaskbarIdentity, property_key};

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

    #[test]
    fn points_a_raw_desktop_pin_and_the_launcher_shortcut_at_the_codex_plus_icon() {
        let root = temp_directory("align");
        let programs = root.join("Programs");
        let pinned = root.join("TaskBar");
        std::fs::create_dir_all(&programs).unwrap();
        std::fs::create_dir_all(&pinned).unwrap();
        let desktop = root.join("ChatGPT.exe");
        let starter = root.join("codexhost-start.exe");
        let icon = root.join("CodeXPlusPlus.ico");
        std::fs::write(&desktop, b"desktop").unwrap();
        std::fs::write(&starter, b"starter").unwrap();
        std::fs::write(&icon, b"icon").unwrap();
        write_test_shortcut(&pinned.join("Codex.lnk"), &desktop, "", None);
        write_test_shortcut(
            &programs.join("CodeX++.lnk"),
            &starter,
            "--run-script keep",
            None,
        );
        let identity = TaskbarIdentity {
            relaunch_command: format!("\"{}\" --launch-window", starter.display()),
            icon_resource: format!("{},0", icon.display()),
            display_name: "CodeX++".into(),
            app_user_model_id: "ChenRan.CodeXPlusPlus.Desktop".into(),
        };

        align_codex_plus_shortcuts_in(Some(&programs), Some(&pinned), &desktop, &identity)
            .expect("align shortcuts");

        let _apartment = ComApartment::initialize().expect("initialize COM");
        let pin = open_shortcut(&pinned.join("Codex.lnk")).expect("reopen pin");
        assert_eq!(
            normalized_executable_key(Path::new(&shortcut_target_path(&pin).unwrap())),
            normalized_executable_key(&starter)
        );
        assert_eq!(shortcut_arguments(&pin).unwrap(), "--launch-window");
        let (pin_icon, pin_index) = shortcut_icon(&pin).unwrap();
        assert_eq!(pin_index, 0);
        assert_eq!(
            normalized_executable_key(Path::new(&pin_icon)),
            normalized_executable_key(&icon)
        );
        assert_eq!(
            shortcut_app_user_model_id(&pin).unwrap(),
            identity.app_user_model_id
        );

        let launcher = open_shortcut(&programs.join("CodeX++.lnk")).expect("reopen launcher");
        assert_eq!(shortcut_arguments(&launcher).unwrap(), "--run-script keep");
        let (launcher_icon, launcher_index) = shortcut_icon(&launcher).unwrap();
        assert_eq!(launcher_index, 0);
        assert_eq!(
            normalized_executable_key(Path::new(&launcher_icon)),
            normalized_executable_key(&icon)
        );
        assert_eq!(
            shortcut_app_user_model_id(&launcher).unwrap(),
            identity.app_user_model_id
        );

        std::fs::remove_dir_all(&root).unwrap();
    }
}
