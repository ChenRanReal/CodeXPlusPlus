//! CLI contract shared by the shell and the local connection-devices page.
use std::env;
use std::error::Error;
use std::path::PathBuf;

use codexplus_platform::{AutostartCommand, AutostartStatus};

use crate::installation_layout::is_source_checkout_build;
use crate::{NPM_LAUNCHER_PATH_ENV, NPM_NODE_PATH_ENV};

fn current_command() -> Result<AutostartCommand, Box<dyn Error>> {
    let wrapper = env::var_os(NPM_LAUNCHER_PATH_ENV).map(PathBuf::from);
    let executable = if wrapper.is_some() {
        env::var_os(NPM_NODE_PATH_ENV)
            .map(PathBuf::from)
            .ok_or("npm autostart requires the current Node path")?
    } else {
        env::current_exe()?
    };
    Ok(AutostartCommand {
        executable,
        wrapper,
    })
}

fn format_status(status: AutostartStatus) -> String {
    match status {
        AutostartStatus::On => "on".into(),
        AutostartStatus::Off => "off".into(),
        AutostartStatus::Invalid(reason) => format!(
            "invalid {}; run `codexplus` again to repair",
            reason.replace(['\r', '\n'], " ")
        ),
    }
}

pub fn status_line() -> String {
    format_status(codexplus_platform::autostart_status())
}

pub fn app_status_line() -> String {
    format_status(codexplus_platform::app_login_status())
}

/// Structured login status for the Desktop settings page. The login reason is
/// only present for an invalid entry so callers can show it as-is.
pub fn app_status_json() -> String {
    let (status, reason) = match codexplus_platform::app_login_status() {
        AutostartStatus::On => ("on", None),
        AutostartStatus::Off => ("off", None),
        AutostartStatus::Invalid(reason) => ("invalid", Some(reason.replace(['\r', '\n'], " "))),
    };
    let mut value = serde_json::Map::new();
    value.insert("status".into(), status.into());
    value.insert(
        "officialCodexLogin".into(),
        codexplus_platform::official_codex_login_enabled().into(),
    );
    if let Some(reason) = reason {
        value.insert("reason".into(), reason.into());
    }
    serde_json::Value::Object(value).to_string()
}

pub fn run(arguments: &[String]) -> Result<(), Box<dyn Error>> {
    match arguments.first().map(String::as_str) {
        Some("on") if arguments.len() == 1 => {
            codexplus_platform::enable_autostart(&current_command()?)?;
        }
        Some("off") if arguments.len() == 1 => codexplus_platform::disable_autostart()?,
        Some("status") if arguments.len() == 1 => println!("{}", status_line()),
        Some("app-on") if arguments.len() == 1 => {
            codexplus_platform::enable_app_login(&current_command()?)?;
        }
        Some("app-off") if arguments.len() == 1 => codexplus_platform::disable_app_login()?,
        Some("app-status") if arguments.len() == 1 => println!("{}", app_status_line()),
        Some("app-status") if arguments.len() == 2 && arguments[1] == "--json" => {
            println!("{}", app_status_json());
        }
        _ => {
            return Err(
                "autostart expects on|off|status|app-on|app-off|app-status [--json]".into(),
            );
        }
    }
    Ok(())
}

pub fn refresh() {
    // `npm start` must not point the login entry at a source build. Explicit
    // `autostart on` still registers whichever program the user ran.
    let result = current_command().and_then(|command| {
        if command.wrapper.is_none() && is_source_checkout_build(&command.executable) {
            return Ok(());
        }
        codexplus_platform::refresh_autostart(&command)
            .and_then(|_| codexplus_platform::refresh_app_login(&command))
            .map_err(Into::into)
    });
    if let Err(error) = result {
        eprintln!("codexplus: could not refresh autostart: {error}");
    }
}
