use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::launcher::{Launcher, Surface};
use crate::readiness::ShellReady;
use crate::{Shell, launcher_action, show_main};

fn run_action(
    app: &AppHandle,
    action: impl FnOnce(&Launcher) -> Result<(), String> + Send + 'static,
) {
    let launcher = app.state::<Shell>().launcher.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(message) = launcher_action(launcher.clone(), action).await {
            if !launcher.is_stopping() {
                app.dialog()
                    .message(message)
                    .title("CodeX++")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }
        }
    });
}

fn update(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.launcher.is_stopping() {
        return;
    }
    let prompt = if shell.locale.starts_with("zh") {
        "检查并安装可用的 CodeX++ 更新？"
    } else {
        "Check for and install available CodeX++ updates?"
    };
    let launcher = shell.launcher.clone();
    let app = app.clone();
    app.dialog()
        .message(prompt)
        .title("CodeX++")
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |confirmed| {
            if confirmed {
                tauri::async_runtime::spawn(async move {
                    let (message, kind) = match launcher_action(launcher, Launcher::update).await {
                        Ok(message) if message.is_empty() => return,
                        Ok(message) => (message, MessageDialogKind::Info),
                        Err(message) => (message, MessageDialogKind::Error),
                    };
                    app.dialog()
                        .message(message)
                        .title("CodeX++")
                        .kind(kind)
                        .show(|_| {});
                });
            }
        });
}

fn zh(locale: &str) -> bool {
    locale.starts_with("zh")
}

fn conflict_message(locale: &str, already_enabled: bool) -> &'static str {
    if zh(locale) {
        if already_enabled {
            "官方 Codex 和 CodeX++ 都开了开机启动，登录时会各启动一份，发生冲突。请关闭其中一个。"
        } else {
            "官方 Codex 已开启开机启动。两者同时开启会在登录时各启动一份，发生冲突。请先在 Codex 里关闭开机启动，再开启 CodeX++。"
        }
    } else if already_enabled {
        "Codex Desktop and CodeX++ are both set to start at login, so they conflict. Turn one of them off."
    } else {
        "Codex Desktop is set to start at login. Turn that off before enabling CodeX++ startup, or both start at login and conflict."
    }
}

fn app_login_checked() -> bool {
    matches!(
        codexplus_platform::app_login_status(),
        codexplus_platform::AutostartStatus::On
    )
}

struct AppLoginItem(CheckMenuItem<tauri::Wry>);

fn set_app_login_checked(app: &AppHandle, checked: bool) {
    if let Some(item) = app.try_state::<AppLoginItem>() {
        let _ = item.0.set_checked(checked);
    }
}

fn warn_conflict(app: &AppHandle, locale: &str, already_enabled: bool) {
    app.dialog()
        .message(conflict_message(locale, already_enabled))
        .title("CodeX++")
        .kind(MessageDialogKind::Warning)
        .show(|_| {});
}

pub(crate) fn warn_if_codex_login_conflicts(app: &AppHandle, locale: &str) {
    if app_login_checked() && codexplus_platform::official_codex_login_enabled() {
        warn_conflict(app, locale, true);
    }
}

fn toggle_app_login(app: &AppHandle, locale: &str) {
    let enabling = !app_login_checked();
    if enabling && codexplus_platform::official_codex_login_enabled() {
        set_app_login_checked(app, false);
        warn_conflict(app, locale, false);
        return;
    }
    let launcher = app.state::<Shell>().launcher.clone();
    let app = app.clone();
    let action = if enabling { "app-on" } else { "app-off" };
    tauri::async_runtime::spawn(async move {
        let result = launcher_action(launcher.clone(), move |launcher| {
            launcher.run(&["autostart", action])
        })
        .await;
        let checked = app_login_checked();
        let app_for_ui = app.clone();
        let launcher_for_ui = launcher.clone();
        let _ = app.run_on_main_thread(move || {
            set_app_login_checked(&app_for_ui, checked);
            if let Err(message) = result
                && !launcher_for_ui.is_stopping()
            {
                app_for_ui
                    .dialog()
                    .message(message)
                    .title("CodeX++")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }
        });
    });
}

fn quit(app: &AppHandle) {
    let launcher = app.state::<Shell>().launcher.clone();
    if !launcher.begin_stop() {
        return;
    }
    // `stop` can terminate a registered shell. Unpublish before invoking it
    // so it can shut the other processes down and return its result here.
    app.state::<ShellReady>().remove_if_owned();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match launcher_action(launcher, |launcher| launcher.run(&["stop"])).await {
            Ok(()) => app.exit(0),
            Err(message) => {
                let exit = app.clone();
                app.dialog()
                    .message(message)
                    .title("CodeX++")
                    .kind(MessageDialogKind::Error)
                    .show(move |_| exit.exit(1));
            }
        }
    });
}

pub(crate) fn install(app: &AppHandle, locale: &str) -> tauri::Result<()> {
    let label = |zh, en| if locale.starts_with("zh") { zh } else { en };
    let item = |id, text| MenuItem::with_id(app, id, text, true, None::<&str>);
    let show = item("show", label("打开 CodeX++ 窗口", "Open CodeX++ Window"))?;
    let official = item(
        "official",
        label("打开官方 Codex Desktop", "Open Official Codex Desktop"),
    )?;
    let connect = item("connect", label("手机与远程连接", "Phone & Remote Access"))?;
    let native_default = item("native-default", label("自有桌面窗口", "CodeX++ Window"))?;
    let official_default = item(
        "official-default",
        label("官方 Codex Desktop", "Official Codex Desktop"),
    )?;
    let preferences = Submenu::with_items(
        app,
        label("默认启动方式", "Default Launch Surface"),
        true,
        &[&native_default, &official_default],
    )?;
    let app_login = CheckMenuItem::with_id(
        app,
        "app-login",
        label("开机启动", "Start at login"),
        true,
        app_login_checked(),
        None::<&str>,
    )?;
    app.manage(AppLoginItem(app_login.clone()));
    let console = item("console", label("诊断与日志", "Diagnostics & Logs"))?;
    let update_item = item("update", label("检查更新", "Check for Updates"))?;
    let restart_item = item("restart", label("重新启动 CodeX++", "Restart CodeX++"))?;
    let quit_item = item(
        "quit",
        label("完全退出 CodeX++", "Quit CodeX++ & Stop Services"),
    )?;
    let first_separator = PredefinedMenuItem::separator(app)?;
    let second_separator = PredefinedMenuItem::separator(app)?;
    let locale = locale.to_owned();
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &official,
            &first_separator,
            &connect,
            &preferences,
            &app_login,
            &second_separator,
            &console,
            &update_item,
            &restart_item,
            &quit_item,
        ],
    )?;
    TrayIconBuilder::with_id("codexplus")
        .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .tooltip("CodeX++")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle(), None);
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => show_main(app, None),
            "official" => run_action(app, Launcher::open_codex),
            "connect" => show_main(app, Some("connect-devices")),
            "app-login" => toggle_app_login(app, &locale),
            "native-default" => {
                run_action(app, |launcher| launcher.set_surface(Surface::NativeShell))
            }
            "official-default" => {
                run_action(app, |launcher| launcher.set_surface(Surface::CodexDesktop))
            }
            "console" => run_action(app, |launcher| launcher.run(&["console"])),
            "update" => update(app),
            "restart" => run_action(app, |launcher| launcher.run(&["restart", "--detach"])),
            "quit" => quit(app),
            _ => (),
        })
        .build(app)?;
    Ok(())
}
