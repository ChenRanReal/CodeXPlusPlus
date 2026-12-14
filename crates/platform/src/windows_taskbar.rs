use std::env;
use std::mem::size_of;
use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{HWND, LPARAM, PROPERTYKEY, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PropVariantClear};
use windows::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemAlloc, CoUninitialize,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible,
};
use windows::core::{BOOL, GUID, PWSTR};

use super::PlatformError;

pub(crate) const APP_USER_MODEL: GUID = GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3);
const RELAUNCH_COMMAND: u32 = 2;
const RELAUNCH_ICON_RESOURCE: u32 = 3;
const RELAUNCH_DISPLAY_NAME: u32 = 4;
pub(crate) const APP_USER_MODEL_ID: u32 = 5;
pub(crate) const DISPLAY_NAME: &str = "CodeX++";
pub(crate) const APP_MODEL_ID: &str = "ChenRan.CodeXPlusPlus.Desktop";
/// `System.AppUserModel.RelaunchCommand` fails with `0x8007007A` past this length,
/// and that failure prevents the icon and AppUserModelID from being committed.
const MAX_SHELL_PROPERTY_UNITS: usize = 259;

/// Window properties applied by `scripts/windows/CodeXPlusPlusTaskbar.cs`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarIdentity {
    pub relaunch_command: String,
    pub icon_resource: String,
    pub display_name: String,
    pub app_user_model_id: String,
}

pub fn current_process_taskbar_identity(host_runtime: &Path) -> TaskbarIdentity {
    let launcher = env::current_exe().unwrap_or_else(|_| PathBuf::from("codexplus.exe"));
    codex_plus_taskbar_identity(&launcher, host_runtime, powershell_executable().as_deref())
}

pub fn codex_plus_taskbar_identity(
    launcher: &Path,
    host_runtime: &Path,
    powershell: Option<&Path>,
) -> TaskbarIdentity {
    let assets = launch_window_assets(host_runtime).or_else(|| launch_window_assets(launcher));
    let (relaunch_command, icon_resource) = if let Some(assets) = assets {
        let command =
            powershell.and_then(|powershell| launch_window_command(powershell, launcher, &assets));
        (
            command.unwrap_or_else(|| quoted_path(launcher)),
            format!("{},0", path_text(&assets.icon)),
        )
    } else {
        (quoted_path(launcher), format!("{},0", path_text(launcher)))
    };
    TaskbarIdentity {
        relaunch_command,
        icon_resource,
        display_name: DISPLAY_NAME.to_owned(),
        app_user_model_id: APP_MODEL_ID.to_owned(),
    }
}

pub fn ensure_process_taskbar_identity(
    process_id: u32,
    identity: &TaskbarIdentity,
) -> Result<bool, PlatformError> {
    let _apartment = ComApartment::initialize()?;
    let windows = titled_windows(process_id)?;
    if windows.is_empty() {
        return Ok(false);
    }
    let mut matched = false;
    for window in windows {
        if window_icon_resource(window)?.as_deref() == Some(identity.icon_resource.as_str()) {
            matched = true;
            continue;
        }
        apply_window_identity(window, identity)?;
        if window_icon_resource(window)?.as_deref() == Some(identity.icon_resource.as_str()) {
            matched = true;
        }
    }
    Ok(matched)
}

struct LaunchWindowAssets {
    icon: PathBuf,
    script: PathBuf,
}

pub(crate) fn codex_plus_icon_path() -> Option<PathBuf> {
    let launcher = env::current_exe().ok()?;
    launch_window_assets(&launcher).map(|assets| assets.icon)
}

fn launch_window_assets(start: &Path) -> Option<LaunchWindowAssets> {
    let mut current = start.parent();
    for _ in 0..8 {
        let directory = current?;
        let icon = directory.join("scripts/windows/CodeXPlusPlus.ico");
        let script = directory.join("scripts/windows/Show-CodeXPlusPlusLaunch.ps1");
        if icon.is_file() && script.is_file() {
            return Some(LaunchWindowAssets { icon, script });
        }
        current = directory.parent();
    }
    None
}

fn launch_window_command(
    powershell: &Path,
    launcher: &Path,
    assets: &LaunchWindowAssets,
) -> Option<String> {
    let root = assets.script.parent()?.parent()?.parent()?;
    let runtime = root.join(".work/CodeXPlusPlus");
    let script = path_text(&assets.script);
    let runtime = path_text(&runtime);
    let powershell = path_text(powershell);
    let with_runtime = format!("-RuntimeDirectory \"{runtime}\"");
    if let Some(starter) = starter_executable(launcher) {
        let starter = path_text(&starter);
        return Some(first_fitting_shell_property([
            format!("\"{starter}\" --run-script \"{powershell}\" \"{script}\" {with_runtime}"),
            format!("\"{starter}\" --run-script \"{powershell}\" \"{script}\""),
            format!("\"{starter}\" --launch-window"),
        ]));
    }
    Some(first_fitting_shell_property([
        format!(
            "\"{powershell}\" -NoLogo -NoProfile -Sta -WindowStyle Hidden -File \"{script}\" {with_runtime}"
        ),
        format!("\"{powershell}\" -NoLogo -NoProfile -Sta -WindowStyle Hidden -File \"{script}\""),
        quoted_path(launcher),
    ]))
}

fn starter_executable(launcher: &Path) -> Option<PathBuf> {
    let candidate = launcher.parent()?.join("codexplus-start.exe");
    candidate.is_file().then_some(candidate)
}

fn powershell_executable() -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    env::split_paths(&path).find_map(|directory| {
        let candidate = directory.join("pwsh.exe");
        candidate.is_file().then_some(candidate)
    })
}

fn quoted_path(path: &Path) -> String {
    format!("\"{}\"", path_text(path))
}

pub(crate) fn path_text(path: &Path) -> String {
    let text = path.to_string_lossy();
    let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        text.into_owned()
    };
    text.replace('/', "\\")
}

fn fits_shell_property(value: &str) -> bool {
    value.encode_utf16().count() <= MAX_SHELL_PROPERTY_UNITS
}

fn first_fitting_shell_property(candidates: impl IntoIterator<Item = String>) -> String {
    let mut shortest = String::new();
    for candidate in candidates {
        if fits_shell_property(&candidate) {
            return candidate;
        }
        if shortest.is_empty() || candidate.encode_utf16().count() < shortest.encode_utf16().count()
        {
            shortest = candidate;
        }
    }
    shortest
}

fn windows_error(context: &str, error: windows::core::Error) -> PlatformError {
    PlatformError::Invalid(format!("{context}: {error}"))
}

pub(crate) struct ComApartment {
    uninitialize: bool,
}

impl ComApartment {
    pub(crate) fn initialize() -> Result<Self, PlatformError> {
        let result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if result.is_ok() {
            Ok(Self { uninitialize: true })
        } else if result == RPC_E_CHANGED_MODE {
            Ok(Self {
                uninitialize: false,
            })
        } else {
            Err(windows_error(
                "cannot initialize taskbar property apartment",
                result.into(),
            ))
        }
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.uninitialize {
            unsafe { CoUninitialize() };
        }
    }
}

struct WindowSearch {
    process_id: u32,
    windows: Vec<HWND>,
}

unsafe extern "system" fn collect_window(window: HWND, parameter: LPARAM) -> BOOL {
    let search = unsafe { &mut *(parameter.0 as *mut WindowSearch) };
    let mut process_id = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut process_id)) };
    let visible = unsafe { IsWindowVisible(window).as_bool() };
    let titled = unsafe { GetWindowTextLengthW(window) > 0 };
    if process_id == search.process_id && visible && titled {
        search.windows.push(window);
    }
    true.into()
}

pub(crate) fn titled_windows(process_id: u32) -> Result<Vec<HWND>, PlatformError> {
    let mut search = WindowSearch {
        process_id,
        windows: Vec::new(),
    };
    unsafe { EnumWindows(Some(collect_window), LPARAM(&raw mut search as isize)) }
        .map_err(|error| windows_error("cannot enumerate desktop windows", error))?;
    Ok(search.windows)
}

fn apply_window_identity(window: HWND, identity: &TaskbarIdentity) -> Result<(), PlatformError> {
    let store = window_store(window)?;
    set_property(&store, RELAUNCH_COMMAND, &identity.relaunch_command)?;
    set_property(&store, RELAUNCH_ICON_RESOURCE, &identity.icon_resource)?;
    set_property(&store, RELAUNCH_DISPLAY_NAME, &identity.display_name)?;
    set_property(&store, APP_USER_MODEL_ID, &identity.app_user_model_id)?;
    unsafe { store.Commit() }
        .map_err(|error| windows_error("cannot commit taskbar properties", error))
}

fn window_icon_resource(window: HWND) -> Result<Option<String>, PlatformError> {
    let store = window_store(window)?;
    let key = property_key(RELAUNCH_ICON_RESOURCE);
    let mut value = unsafe { store.GetValue(&key) }
        .map_err(|error| windows_error("cannot read taskbar icon", error))?;
    let text = propvariant_string(&value);
    unsafe {
        PropVariantClear(&mut value).ok();
    }
    Ok(text)
}

fn window_store(window: HWND) -> Result<IPropertyStore, PlatformError> {
    unsafe { SHGetPropertyStoreForWindow(window) }
        .map_err(|error| windows_error("cannot open window property store", error))
}

fn set_property(store: &IPropertyStore, id: u32, text: &str) -> Result<(), PlatformError> {
    let key = property_key(id);
    let mut value = string_propvariant(text)?;
    let result = unsafe { store.SetValue(&key, &value) };
    unsafe {
        PropVariantClear(&mut value).ok();
    }
    result.map_err(|error| windows_error("cannot set taskbar property", error))
}

fn string_propvariant(text: &str) -> Result<PROPVARIANT, PlatformError> {
    let wide = wide_null(text);
    let bytes = wide.len() * size_of::<u16>();
    let pointer = unsafe { CoTaskMemAlloc(bytes) }.cast::<u16>();
    if pointer.is_null() {
        return Err(PlatformError::Invalid(
            "cannot allocate taskbar property text".into(),
        ));
    }
    unsafe { std::ptr::copy_nonoverlapping(wide.as_ptr(), pointer, wide.len()) };
    let mut value = PROPVARIANT::default();
    unsafe {
        let inner = &mut value.Anonymous.Anonymous;
        inner.vt = VT_LPWSTR;
        inner.Anonymous.pwszVal = PWSTR(pointer);
    }
    Ok(value)
}

pub(crate) fn property_key(id: u32) -> PROPERTYKEY {
    PROPERTYKEY {
        fmtid: APP_USER_MODEL,
        pid: id,
    }
}

pub(crate) fn propvariant_string(value: &PROPVARIANT) -> Option<String> {
    unsafe {
        let inner = &value.Anonymous.Anonymous;
        if inner.vt != VT_LPWSTR {
            return None;
        }
        let pointer = inner.Anonymous.pwszVal;
        if pointer.0.is_null() {
            return None;
        }
        let mut length = 0;
        while *pointer.0.add(length) != 0 {
            length += 1;
        }
        Some(String::from_utf16_lossy(std::slice::from_raw_parts(
            pointer.0, length,
        )))
    }
}

pub(crate) fn wide_null(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    use windows::Win32::Foundation::{LRESULT, WPARAM};
    use windows::core::PCWSTR;

    unsafe extern "system" fn window_proc(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe {
            windows::Win32::UI::WindowsAndMessaging::DefWindowProcW(window, message, wparam, lparam)
        }
    }

    #[test]
    fn uses_the_repository_launch_window_icon() {
        let root =
            std::env::temp_dir().join(format!("codexplus-taskbar-icon-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("scripts/windows")).unwrap();
        let icon = root.join("scripts/windows/CodeXPlusPlus.ico");
        let script = root.join("scripts/windows/Show-CodeXPlusPlusLaunch.ps1");
        std::fs::write(&icon, b"icon").unwrap();
        std::fs::write(&script, b"script").unwrap();
        let launcher = root.join("target/debug/codexplus.exe");
        let starter = root.join("target/debug/codexplus-start.exe");
        let powershell = Path::new(r"C:\Program Files\PowerShell\7\pwsh.exe");

        let without_starter = codex_plus_taskbar_identity(
            &launcher,
            &root.join("packages/host-runtime/dist/main.js"),
            Some(powershell),
        );
        std::fs::create_dir_all(starter.parent().unwrap()).unwrap();
        std::fs::write(&starter, b"stub").unwrap();
        let identity = codex_plus_taskbar_identity(
            &launcher,
            &root.join("packages/host-runtime/dist/main.js"),
            Some(powershell),
        );
        let prefixed_runtime = PathBuf::from(format!(
            r"\\?\{}",
            root.join("packages/host-runtime/dist/main.js").display()
        ));
        let prefixed = codex_plus_taskbar_identity(&launcher, &prefixed_runtime, Some(powershell));
        std::fs::remove_dir_all(&root).unwrap();

        let icon_resource = format!("{},0", path_text(&icon));
        assert_eq!(without_starter.icon_resource, icon_resource);
        assert_eq!(identity.icon_resource, icon_resource);
        assert_eq!(prefixed.icon_resource, icon_resource);
        for command in [
            &without_starter.relaunch_command,
            &identity.relaunch_command,
            &prefixed.relaunch_command,
        ] {
            assert!(
                command.encode_utf16().count() <= MAX_SHELL_PROPERTY_UNITS,
                "{command}"
            );
            assert!(!command.contains(r"\\?\"), "{command}");
        }
        assert!(
            without_starter
                .relaunch_command
                .contains("Show-CodeXPlusPlusLaunch.ps1"),
            "{}",
            without_starter.relaunch_command
        );
        assert!(
            identity.relaunch_command.contains("codexplus-start.exe"),
            "{}",
            identity.relaunch_command
        );
        assert_eq!(identity.display_name, "CodeX++");
        assert_eq!(identity.app_user_model_id, "ChenRan.CodeXPlusPlus.Desktop");
    }

    #[test]
    fn keeps_shell_properties_usable_when_paths_are_extended_or_long() {
        assert_eq!(
            path_text(Path::new(r"\\?\D:\Project\Codex++\CodeXPlusPlus.ico")),
            r"D:\Project\Codex++\CodeXPlusPlus.ico"
        );
        assert_eq!(
            path_text(Path::new(r"\\?\UNC\server\share\CodeXPlusPlus.ico")),
            r"\\server\share\CodeXPlusPlus.ico"
        );
        let long_script = format!(r#""{}""#, "x".repeat(280));
        let flag = r#""D:\codexplus-start.exe" --launch-window"#.to_owned();
        assert_eq!(
            first_fitting_shell_property([long_script, flag.clone()]),
            flag
        );
    }

    #[test]
    fn uses_the_launcher_icon_without_a_repository_launch_window() {
        let identity = codex_plus_taskbar_identity(
            Path::new(r"C:\Program Files\CodeX++\codexplus.exe"),
            Path::new(r"C:\Program Files\CodeX++\app\host-runtime.mjs"),
            None,
        );
        assert_eq!(
            identity.icon_resource,
            r"C:\Program Files\CodeX++\codexplus.exe,0"
        );
        assert_eq!(
            identity.relaunch_command,
            r#""C:\Program Files\CodeX++\codexplus.exe""#
        );
    }

    #[test]
    fn writes_the_taskbar_icon_onto_a_window() {
        let class_name = wide_null(&format!("CodexHostTaskbar{}", std::process::id()));
        let title = wide_null("CodeX++");
        let class = windows::Win32::UI::WindowsAndMessaging::WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        let atom = unsafe { windows::Win32::UI::WindowsAndMessaging::RegisterClassW(&class) };
        assert_ne!(atom, 0, "register taskbar test window");
        let window = unsafe {
            windows::Win32::UI::WindowsAndMessaging::CreateWindowExW(
                windows::Win32::UI::WindowsAndMessaging::WINDOW_EX_STYLE(0),
                PCWSTR(class_name.as_ptr()),
                PCWSTR(title.as_ptr()),
                windows::Win32::UI::WindowsAndMessaging::WS_OVERLAPPEDWINDOW
                    | windows::Win32::UI::WindowsAndMessaging::WS_VISIBLE,
                -2400,
                -2400,
                120,
                80,
                None,
                None,
                None,
                None,
            )
        }
        .expect("create taskbar test window");
        let identity = TaskbarIdentity {
            relaunch_command: r#""C:\pwsh.exe" -File "C:\Show-CodeXPlusPlusLaunch.ps1""#.to_owned(),
            icon_resource: r"D:\Project\Codex++\scripts\windows\CodeXPlusPlus.ico,0".to_owned(),
            display_name: DISPLAY_NAME.to_owned(),
            app_user_model_id: APP_MODEL_ID.to_owned(),
        };
        let matched = ensure_process_taskbar_identity(std::process::id(), &identity);
        let icon = window_icon_resource(window);
        unsafe {
            windows::Win32::UI::WindowsAndMessaging::DestroyWindow(window).ok();
        }
        assert!(matched.expect("apply taskbar identity"));
        assert_eq!(
            icon.expect("read taskbar icon").as_deref(),
            Some(identity.icon_resource.as_str())
        );
    }
}
