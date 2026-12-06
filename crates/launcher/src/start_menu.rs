#![forbid(unsafe_code)]
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
const CONSOLE_ARGUMENT: &str = "--console";
#[cfg(target_os = "windows")]
const LAUNCH_ARGUMENT: &str = "launch";
#[cfg(target_os = "windows")]
const RUN_SCRIPT_ARGUMENT: &str = "--run-script";
#[cfg(target_os = "windows")]
const LAUNCH_WINDOW_ARGUMENT: &str = "--launch-window";

#[cfg(target_os = "windows")]
fn launcher_command() -> Result<std::process::Command, Box<dyn std::error::Error>> {
    use std::env;
    use std::process::Command;

    use codexhost_platform::{canonical_existing_file, configure_background_command};

    let executable = env::current_exe()?;
    let directory = executable
        .parent()
        .ok_or("codexhost Start Menu executable has no parent directory")?;
    let launcher = canonical_existing_file(&directory.join("codexhost.exe"))?;
    let mut command = Command::new(launcher);
    configure_background_command(&mut command);
    Ok(command)
}

#[cfg(target_os = "windows")]
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut command = launcher_command()?;
    command.arg("--start-menu");
    command.spawn()?;
    Ok(())
}

/// Opens the codexhost console without flashing a terminal window.
#[cfg(target_os = "windows")]
fn run_console() -> Result<(), Box<dyn std::error::Error>> {
    let output = launcher_command()?.arg("console").output()?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(stderr.trim().to_owned().into())
}

#[cfg(target_os = "windows")]
fn run_autostart() -> Result<std::process::ExitStatus, Box<dyn std::error::Error>> {
    Ok(launcher_command()?.args(["web", "--background"]).status()?)
}

/// Forwards a launch to the console Launcher without creating a console window
/// for it. Scripts that launch codexhost from Explorer can start this
/// GUI-subsystem executable instead of `codexhost.exe` to avoid the console
/// flash that `Start-Process -WindowStyle Hidden` still produces for a console
/// application.
#[cfg(target_os = "windows")]
fn run_launch() -> Result<std::process::ExitStatus, Box<dyn std::error::Error>> {
    let mut command = launcher_command()?;
    command.args(std::env::args_os().skip(1));
    Ok(command.status()?)
}

/// Opens the CodeX++ launch window. The taskbar relaunch command uses this
/// short form when the full script command would exceed the shell property limit.
#[cfg(target_os = "windows")]
fn run_launch_window() -> Result<std::process::ExitStatus, Box<dyn std::error::Error>> {
    use std::process::Command;

    use codexhost_platform::configure_background_command;

    let executable = std::env::current_exe()?;
    let script =
        launch_window_script(&executable).ok_or("CodeX++ launch window script was not found")?;
    let powershell = launch_window_powershell(&script)
        .ok_or("PowerShell 7 is required to open the CodeX++ launch window")?;
    let mut command = Command::new(powershell);
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-Sta",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(script);
    configure_background_command(&mut command);
    Ok(command.status()?)
}

#[cfg(target_os = "windows")]
fn launch_window_script(start: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut current = start.parent();
    for _ in 0..8 {
        let directory = current?;
        let script = directory.join("scripts/windows/Show-CodeXPlusPlusLaunch.ps1");
        if script.is_file() {
            return Some(script);
        }
        current = directory.parent();
    }
    None
}

#[cfg(target_os = "windows")]
fn launch_window_powershell(script: &std::path::Path) -> Option<std::path::PathBuf> {
    let bundled = script
        .parent()?
        .parent()?
        .parent()?
        .join(".work/CodeXPlusPlus/PowerShell7/pwsh.exe");
    if bundled.is_file() {
        return Some(bundled);
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).find_map(|directory| {
        let candidate = directory.join("pwsh.exe");
        candidate.is_file().then_some(candidate)
    })
}

/// Runs a PowerShell script in a windowless process. Shortcuts that need a
/// graphics or status window can point here instead of launching `pwsh.exe`
/// directly, which creates a console window before `-WindowStyle Hidden` runs.
#[cfg(target_os = "windows")]
fn run_script() -> Result<std::process::ExitStatus, Box<dyn std::error::Error>> {
    use std::process::Command;

    use codexhost_platform::configure_background_command;

    let mut arguments = std::env::args_os().skip(2);
    let powershell = arguments
        .next()
        .ok_or("--run-script requires a PowerShell executable")?;
    let script = arguments
        .next()
        .ok_or("--run-script requires a script path")?;
    let mut command = Command::new(powershell);
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-Sta",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(script)
        .args(arguments);
    configure_background_command(&mut command);
    Ok(command.status()?)
}

#[cfg(target_os = "windows")]
fn main() {
    let argument = std::env::args().nth(1);
    if argument.as_deref() == Some("--autostart") {
        // Login startup has no UI, including on failure. The Launcher records
        // background startup failures for `codexhost status`.
        std::process::exit(run_autostart().map_or(1, |status| status.code().unwrap_or(1)));
    }
    if argument.as_deref() == Some(CONSOLE_ARGUMENT) {
        if let Err(error) = run_console() {
            codexhost_platform::show_error_dialog(&format!(
                "codexhost console could not open: {error}"
            ));
        }
        return;
    }
    if argument.as_deref() == Some(LAUNCH_ARGUMENT) {
        std::process::exit(run_launch().map_or(1, |status| status.code().unwrap_or(1)));
    }
    if argument.as_deref() == Some(LAUNCH_WINDOW_ARGUMENT) {
        std::process::exit(run_launch_window().map_or(1, |status| status.code().unwrap_or(1)));
    }
    if argument.as_deref() == Some(RUN_SCRIPT_ARGUMENT) {
        std::process::exit(run_script().map_or(1, |status| status.code().unwrap_or(1)));
    }
    if let Err(error) = run() {
        codexhost_platform::show_error_dialog(&format!("codexhost could not start: {error}"));
    }
}

#[cfg(not(target_os = "windows"))]
fn main() {}
