//! Windows notification-area icon for the running CodeX++ Desktop.

use std::cell::RefCell;
use std::mem::size_of;

use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DispatchMessageW,
    GetCursorPos, GetMessageW, HICON, IDI_APPLICATION, LoadIconW, MF_SEPARATOR, MF_STRING, MSG,
    PostMessageW, PostQuitMessage, RegisterClassW, RegisterWindowMessageW, SW_RESTORE,
    SetForegroundWindow, ShowWindow, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu,
    TranslateMessage, WINDOW_EX_STYLE, WM_APP, WM_CONTEXTMENU, WM_DESTROY, WM_LBUTTONUP, WM_NULL,
    WM_RBUTTONUP, WNDCLASSW, WS_POPUP,
};
use windows::core::PCWSTR;

use super::PlatformError;
use super::windows_taskbar::{titled_windows, wide_null};

const TRAY_ICON_ID: u32 = 1;
const TRAY_CALLBACK_MESSAGE: u32 = WM_APP + 1;
const OPEN_COMMAND: usize = 1;
const RESTART_COMMAND: usize = 2;
const QUIT_COMMAND: usize = 3;
const ICON_RESOURCE_ID: u32 = 1;

/// A lifecycle action requested from the CodeX++ tray menu. Opening the
/// window is handled inside the tray; these actions are forwarded to the
/// Launcher because it owns process shutdown and relaunch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayCommand {
    Restart,
    Quit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TraySelection {
    Open,
    Restart,
    Quit,
}

#[derive(Clone, Copy)]
struct TrayLabels {
    open: &'static str,
    restart: &'static str,
    quit: &'static str,
}

struct TrayState {
    desktop_process_id: u32,
    labels: TrayLabels,
    on_command: Box<dyn Fn(TrayCommand) + Send>,
    icon: HICON,
    taskbar_created_message: u32,
}

thread_local! {
    static TRAY_STATE: RefCell<Option<TrayState>> = const { RefCell::new(None) };
}

/// Adds a CodeX++ icon to the Windows notification area and keeps it alive for
/// the rest of the Launcher process. The icon re-adds itself when Explorer
/// restarts, and left-clicking it brings the managed Desktop to the front.
pub fn start_tray_icon(
    desktop_process_id: u32,
    on_command: impl Fn(TrayCommand) + Send + 'static,
) -> Result<(), PlatformError> {
    let labels = tray_labels_for_locale(&super::windows_ui::user_locale_name());
    std::thread::Builder::new()
        .name("codexhost-tray".into())
        .spawn(move || run_tray(desktop_process_id, labels, Box::new(on_command)))
        .map_err(|error| {
            PlatformError::Invalid(format!("cannot start the CodeX++ tray icon: {error}"))
        })?;
    Ok(())
}

fn run_tray(
    desktop_process_id: u32,
    labels: TrayLabels,
    on_command: Box<dyn Fn(TrayCommand) + Send>,
) {
    let instance = match unsafe { GetModuleHandleW(None) } {
        Ok(module) => HINSTANCE(module.0),
        Err(error) => {
            eprintln!("codexhost launcher: cannot open the module for the tray icon: {error}");
            return;
        }
    };
    let icon = unsafe {
        LoadIconW(
            Some(instance),
            PCWSTR(ICON_RESOURCE_ID as usize as *const u16),
        )
    }
    .or_else(|_| unsafe { LoadIconW(None, IDI_APPLICATION) });
    let icon = match icon {
        Ok(icon) => icon,
        Err(error) => {
            eprintln!("codexhost launcher: cannot load a tray icon: {error}");
            return;
        }
    };
    let taskbar_created_message =
        unsafe { RegisterWindowMessageW(PCWSTR(wide_null("TaskbarCreated").as_ptr())) };
    let class_name = wide_null(&format!("CodexHostTrayWindow{}", std::process::id()));
    let window_title = wide_null("CodeX++");
    let class = WNDCLASSW {
        hInstance: instance,
        lpfnWndProc: Some(tray_window_proc),
        lpszClassName: PCWSTR(class_name.as_ptr()),
        ..Default::default()
    };
    if unsafe { RegisterClassW(&class) } == 0 {
        eprintln!("codexhost launcher: cannot register the tray window class");
        return;
    }
    let window = match unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_name.as_ptr()),
            PCWSTR(window_title.as_ptr()),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )
    } {
        Ok(window) => window,
        Err(error) => {
            eprintln!("codexhost launcher: cannot create the tray window: {error}");
            return;
        }
    };
    TRAY_STATE.with(|state| {
        *state.borrow_mut() = Some(TrayState {
            desktop_process_id,
            labels,
            on_command,
            icon,
            taskbar_created_message,
        });
    });
    if !add_icon(window, icon) {
        eprintln!("codexhost launcher: the CodeX++ tray icon could not be added");
    }
    let mut message = MSG::default();
    loop {
        let result = unsafe { GetMessageW(&mut message, None, 0, 0) };
        if result.0 <= 0 {
            break;
        }
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

fn add_icon(window: HWND, icon: HICON) -> bool {
    let mut data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uID: TRAY_ICON_ID,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
        uCallbackMessage: TRAY_CALLBACK_MESSAGE,
        hIcon: icon,
        ..Default::default()
    };
    let tip = wide_null("CodeX++");
    data.szTip[..tip.len()].copy_from_slice(&tip);
    unsafe { Shell_NotifyIconW(NIM_ADD, &data).as_bool() }
}

fn remove_icon(window: HWND) {
    let data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uID: TRAY_ICON_ID,
        ..Default::default()
    };
    unsafe {
        let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    }
}

fn show_menu(window: HWND, labels: &TrayLabels) -> Option<TraySelection> {
    let menu = unsafe { CreatePopupMenu() }.ok()?;
    let open = wide_null(labels.open);
    let restart = wide_null(labels.restart);
    let quit = wide_null(labels.quit);
    unsafe {
        let _ = AppendMenuW(menu, MF_STRING, OPEN_COMMAND, PCWSTR(open.as_ptr()));
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
        let _ = AppendMenuW(menu, MF_STRING, RESTART_COMMAND, PCWSTR(restart.as_ptr()));
        let _ = AppendMenuW(menu, MF_STRING, QUIT_COMMAND, PCWSTR(quit.as_ptr()));
    }
    let mut point = POINT::default();
    if unsafe { GetCursorPos(&mut point) }.is_err() {
        unsafe {
            let _ = DestroyMenu(menu);
        }
        return None;
    }
    unsafe {
        let _ = SetForegroundWindow(window);
    }
    let selected = unsafe {
        TrackPopupMenu(
            menu,
            TPM_RIGHTBUTTON | TPM_RETURNCMD,
            point.x,
            point.y,
            None,
            window,
            None,
        )
    };
    unsafe {
        let _ = DestroyMenu(menu);
        let _ = PostMessageW(Some(window), WM_NULL, WPARAM(0), LPARAM(0));
    }
    match selected.0 as usize {
        OPEN_COMMAND => Some(TraySelection::Open),
        RESTART_COMMAND => Some(TraySelection::Restart),
        QUIT_COMMAND => Some(TraySelection::Quit),
        _ => None,
    }
}

fn focus_desktop(process_id: u32) {
    let Ok(windows) = titled_windows(process_id) else {
        return;
    };
    let Some(window) = windows.first() else {
        return;
    };
    unsafe {
        let _ = ShowWindow(*window, SW_RESTORE);
        let _ = SetForegroundWindow(*window);
    }
}

/// The menu runs a modal message loop, so the state borrow must be released
/// before it opens; otherwise a nested tray message would panic on reborrow.
fn show_context_menu(window: HWND) {
    let labels = TRAY_STATE.with(|state| state.borrow().as_ref().map(|state| state.labels));
    let Some(labels) = labels else {
        return;
    };
    if let Some(selection) = show_menu(window, &labels) {
        dispatch(selection);
    }
}

fn dispatch(selection: TraySelection) {
    TRAY_STATE.with(|state| {
        let state = state.borrow();
        let Some(state) = state.as_ref() else {
            return;
        };
        match selection {
            TraySelection::Open => focus_desktop(state.desktop_process_id),
            TraySelection::Restart => (state.on_command)(TrayCommand::Restart),
            TraySelection::Quit => (state.on_command)(TrayCommand::Quit),
        }
    });
}

unsafe extern "system" fn tray_window_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let taskbar_created = TRAY_STATE.with(|state| {
        state
            .borrow()
            .as_ref()
            .map(|state| state.taskbar_created_message)
    });
    if message != 0 && Some(message) == taskbar_created {
        TRAY_STATE.with(|state| {
            if let Some(state) = state.borrow().as_ref() {
                add_icon(window, state.icon);
            }
        });
        return LRESULT(0);
    }
    match message {
        TRAY_CALLBACK_MESSAGE => {
            match lparam.0 as u32 {
                WM_LBUTTONUP => dispatch(TraySelection::Open),
                WM_RBUTTONUP => {
                    show_context_menu(window);
                }
                _ => {}
            }
            LRESULT(0)
        }
        WM_CONTEXTMENU => {
            show_context_menu(window);
            LRESULT(0)
        }
        WM_DESTROY => {
            remove_icon(window);
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

fn tray_labels_for_locale(locale: &str) -> TrayLabels {
    let locale = locale.to_ascii_lowercase();
    if locale.starts_with("zh") {
        if locale.starts_with("zh-tw")
            || locale.starts_with("zh-hk")
            || locale.starts_with("zh-mo")
            || locale.starts_with("zh-hant")
        {
            TrayLabels {
                open: "開啟 CodeX++ 視窗",
                restart: "重新啟動 CodeX++",
                quit: "完全退出 CodeX++（停止所有程式）",
            }
        } else {
            TrayLabels {
                open: "打开 CodeX++ 窗口",
                restart: "重新启动 CodeX++",
                quit: "完全退出 CodeX++（停止所有进程）",
            }
        }
    } else {
        TrayLabels {
            open: "Open CodeX++ Window",
            restart: "Restart CodeX++",
            quit: "Quit CodeX++ & Stop All Processes",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_follow_simplified_traditional_and_english_locales() {
        assert_eq!(tray_labels_for_locale("zh-TW").restart, "重新啟動 CodeX++");
        assert_eq!(
            tray_labels_for_locale("zh-Hans-CN").restart,
            "重新启动 CodeX++"
        );
        assert_eq!(tray_labels_for_locale("en-US").restart, "Restart CodeX++");
    }
}
