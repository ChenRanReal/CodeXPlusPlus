//! One-click restart of the local CodeX++ Desktop and independent Host service.
use std::env;
use std::error::Error;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use codexhost_platform::{atomic_replace_file, configure_detached_service_command};
use fs2::FileExt;
use serde::{Deserialize, Serialize};

use crate::installation_layout::InstalledResources;
use crate::startup_record::data_directory;
use crate::{ResolvedLaunchOptions, desktop_attachment, host_service, web_service};

const LAUNCH_RECORD_FILE: &str = "desktop-launch-v1.json";
const RESTART_LOCK_FILE: &str = "restart.lock";
const RESTART_ERROR_LOG: &str = "diagnostics/restart-error.log";
const WORKER_GRACE_DELAY: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecordedDesktopLaunch {
    pub launcher: PathBuf,
    pub windows_direct: bool,
    pub shim: PathBuf,
    pub node: PathBuf,
    pub host_runtime: PathBuf,
    pub desktop_controller: PathBuf,
    pub renderer_extension: PathBuf,
    #[serde(default)]
    pub pi: Option<PathBuf>,
    #[serde(default)]
    pub custom_install_root: Option<PathBuf>,
    #[serde(default)]
    pub web_service: Option<String>,
    #[serde(default)]
    pub console: Option<String>,
    #[serde(default)]
    pub dev_version: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
struct RestartOptions {
    detach: bool,
    worker: bool,
    data: Option<PathBuf>,
    node: Option<PathBuf>,
    host_runtime: Option<PathBuf>,
}

fn parse_options(arguments: &[String]) -> Result<RestartOptions, String> {
    let mut options = RestartOptions::default();
    let mut index = 0;
    while index < arguments.len() {
        match arguments[index].as_str() {
            "--detach" => options.detach = true,
            "--worker" => options.worker = true,
            flag @ ("--data" | "--node" | "--host-runtime") => {
                index += 1;
                let value = arguments
                    .get(index)
                    .ok_or_else(|| format!("{flag} requires a path"))?;
                let path = PathBuf::from(value);
                if !path.is_absolute() {
                    return Err(format!("{flag} must be absolute"));
                }
                match flag {
                    "--data" => options.data = Some(path),
                    "--node" => options.node = Some(path),
                    "--host-runtime" => options.host_runtime = Some(path),
                    _ => unreachable!(),
                }
            }
            unknown => return Err(format!("unknown restart option: {unknown}")),
        }
        index += 1;
    }
    if options.detach && options.worker {
        return Err("--detach and --worker cannot be combined".into());
    }
    Ok(options)
}

pub(crate) fn record_desktop_launch(
    options: &ResolvedLaunchOptions,
    windows_direct: bool,
    custom_install_root: Option<&Path>,
) {
    let Some(data) = data_directory() else {
        return;
    };
    let Ok(launcher) = env::current_exe().and_then(|path| path.canonicalize()) else {
        return;
    };
    let record = RecordedDesktopLaunch {
        launcher,
        windows_direct,
        shim: options.shim.clone(),
        node: options.node.clone(),
        host_runtime: options.host_runtime.clone(),
        desktop_controller: options.desktop_controller.clone(),
        renderer_extension: options.renderer_extension.clone(),
        pi: options.pi.clone(),
        custom_install_root: custom_install_root.map(Path::to_path_buf),
        web_service: env::var("CODEXHOST_WEB_SERVICE")
            .ok()
            .filter(|value| matches!(value.as_str(), "0" | "1")),
        console: env::var("CODEXHOST_CONSOLE")
            .ok()
            .filter(|value| matches!(value.as_str(), "0" | "1")),
        dev_version: env::var("CODEXHOST_DEV_VERSION")
            .ok()
            .filter(|value| !value.is_empty()),
    };
    let _ = write_launch_record(&data, &record);
}

fn write_launch_record(data: &Path, record: &RecordedDesktopLaunch) -> Result<(), Box<dyn Error>> {
    fs::create_dir_all(data)?;
    let bytes = serde_json::to_vec_pretty(record)?;
    let temporary = data.join(format!("{LAUNCH_RECORD_FILE}.{}.tmp", std::process::id()));
    let mut open = OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    let result = (|| -> Result<(), Box<dyn Error>> {
        let mut file = open.open(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        atomic_replace_file(&temporary, &data.join(LAUNCH_RECORD_FILE))?;
        Ok(())
    })();
    let _ = fs::remove_file(&temporary);
    result
}

fn read_valid_launch_record(data: &Path) -> Option<RecordedDesktopLaunch> {
    let bytes = fs::read(data.join(LAUNCH_RECORD_FILE)).ok()?;
    let record: RecordedDesktopLaunch = serde_json::from_slice(&bytes).ok()?;
    let required = [
        &record.launcher,
        &record.shim,
        &record.node,
        &record.host_runtime,
        &record.desktop_controller,
        &record.renderer_extension,
    ];
    if required
        .iter()
        .all(|path| path.is_absolute() && path.is_file())
    {
        Some(record)
    } else {
        None
    }
}

fn try_acquire_restart_lock(data: &Path) -> Result<Option<fs::File>, Box<dyn Error>> {
    fs::create_dir_all(data)?;
    let mut open = OpenOptions::new();
    open.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    let file = open.open(data.join(RESTART_LOCK_FILE))?;
    match file.try_lock_exclusive() {
        Ok(()) => Ok(Some(file)),
        Err(error)
            if error.kind() == std::io::ErrorKind::WouldBlock
                || error.raw_os_error() == Some(33) =>
        {
            Ok(None)
        }
        Err(error) => Err(error.into()),
    }
}

fn host_arguments(action: &str, node: &Path, host_runtime: &Path, data: &Path) -> Vec<String> {
    vec![
        action.to_owned(),
        "--node".to_owned(),
        node.to_string_lossy().into_owned(),
        "--host-runtime".to_owned(),
        host_runtime.to_string_lossy().into_owned(),
        "--data".to_owned(),
        data.to_string_lossy().into_owned(),
    ]
}

fn build_relaunch_command(
    fallback_launcher: &Path,
    data: &Path,
    node: &Path,
    host_runtime: &Path,
    recorded: Option<&RecordedDesktopLaunch>,
) -> Command {
    let launcher = recorded
        .map(|record| record.launcher.as_path())
        .unwrap_or(fallback_launcher);
    let mut command = Command::new(launcher);
    command.arg("launch");
    if let Some(record) = recorded {
        #[cfg(target_os = "windows")]
        if record.windows_direct {
            command.arg("--windows-direct");
        }
        command
            .arg("--shim")
            .arg(&record.shim)
            .arg("--node")
            .arg(&record.node)
            .arg("--host-runtime")
            .arg(&record.host_runtime)
            .arg("--desktop-controller")
            .arg(&record.desktop_controller)
            .arg("--renderer")
            .arg(&record.renderer_extension);
        if let Some(pi) = &record.pi
            && pi.is_file()
        {
            command.arg("--pi").arg(pi);
        }
        if !record.windows_direct
            && let Some(custom_install) = &record.custom_install_root
            && custom_install.is_dir()
        {
            command.arg("--custom-install").arg(custom_install);
        }
        if let Some(web_service) = &record.web_service {
            command.env("CODEXHOST_WEB_SERVICE", web_service);
        }
        if let Some(console) = &record.console {
            command.env("CODEXHOST_CONSOLE", console);
        }
        if let Some(dev_version) = &record.dev_version {
            command.env("CODEXHOST_DEV_VERSION", dev_version);
        }
    } else {
        command
            .arg("--node")
            .arg(node)
            .arg("--host-runtime")
            .arg(host_runtime);
    }
    command
        .env("CODEXHOST_DATA_DIR", data)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn spawn_detached_worker(
    data: &Path,
    node: Option<&Path>,
    host_runtime: Option<&Path>,
) -> Result<(), Box<dyn Error>> {
    let executable = env::current_exe()?.canonicalize()?;
    let mut command = Command::new(executable);
    command
        .arg("restart")
        .arg("--worker")
        .arg("--data")
        .arg(data);
    if let Some(node) = node {
        command.arg("--node").arg(node);
    }
    if let Some(host_runtime) = host_runtime {
        command.arg("--host-runtime").arg(host_runtime);
    }
    command
        .env("CODEXHOST_DATA_DIR", data)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    configure_detached_service_command(&mut command)?;
    command.spawn()?;
    Ok(())
}

fn write_error_log(data: &Path, error: &dyn std::fmt::Display) {
    let path = data.join(RESTART_ERROR_LOG);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(path, format!("{error}\n"));
}

fn perform_restart(options: &RestartOptions, data: &Path) -> Result<(), Box<dyn Error>> {
    if options.worker {
        // Give the Host RPC response a brief moment to flush before tearing down Desktop.
        thread::sleep(WORKER_GRACE_DELAY);
    }
    let Some(_lock) = try_acquire_restart_lock(data)? else {
        return Ok(());
    };
    let installed = InstalledResources::from_current_executable()?;
    let recorded = read_valid_launch_record(data);
    let node = options
        .node
        .clone()
        .or_else(|| recorded.as_ref().map(|record| record.node.clone()))
        .or_else(|| env::var_os(crate::NPM_NODE_PATH_ENV).map(PathBuf::from))
        .unwrap_or(installed.node);
    let host_runtime = options
        .host_runtime
        .clone()
        .or_else(|| recorded.as_ref().map(|record| record.host_runtime.clone()))
        .unwrap_or(installed.host_runtime);
    let web_options = web_service::Options {
        node: node.clone(),
        host_node: node.clone(),
        host_runtime: host_runtime.clone(),
        runtime: installed.web_runtime,
        data: data.to_path_buf(),
        ready: None,
    };
    let web_was_running = web_service::owner(data)
        .ok()
        .flatten()
        .is_some_and(|owner| owner.web_running().unwrap_or(false));

    // 1. Stop managed Desktop and ensure no stray Desktop process remains.
    let _ = desktop_attachment::stop_managed(data);
    #[cfg(target_os = "windows")]
    {
        let installation = if recorded
            .as_ref()
            .is_some_and(|record| record.windows_direct)
        {
            codexhost_platform::discover_registered_codex_desktop().map_err(Into::into)
        } else {
            crate::discover_desktop(
                recorded
                    .as_ref()
                    .and_then(|record| record.custom_install_root.as_deref()),
            )
        };
        if let Ok(installation) = installation {
            crate::force_stop_external_desktop(&installation, Duration::from_secs(10))?;
        }
    }

    // 2. Stop Web if running so it releases its connection to the old Host.
    if web_was_running {
        let _web_guard = host_service::lifecycle_lock(data, "web-service-lifecycle.lock")?;
        web_service::stop(&web_options, None)?;
    }

    // 3. Stop the independent Shared Host (interrupting running tasks and reaping its tree).
    if host_service::current_runtime(data).is_some() {
        host_service::run(&host_arguments("stop", &node, &host_runtime, data))?;
    }

    // 4. Start a fresh independent Shared Host.
    host_service::run(&host_arguments("ensure", &node, &host_runtime, data))?;

    // 5. Restore Web if it was running before the restart.
    if web_was_running {
        let _web_guard = host_service::lifecycle_lock(data, "web-service-lifecycle.lock")?;
        web_service::ensure(&web_options, None)?;
    }

    // 6. Relaunch Desktop with its recorded configuration.
    let fallback_launcher = env::current_exe()?.canonicalize()?;
    let mut launch = build_relaunch_command(
        &fallback_launcher,
        data,
        &node,
        &host_runtime,
        recorded.as_ref(),
    );
    configure_detached_service_command(&mut launch)?;
    launch.spawn()?;
    let _ = fs::remove_file(data.join(RESTART_ERROR_LOG));
    Ok(())
}

pub(crate) fn run(arguments: &[String]) -> Result<(), Box<dyn Error>> {
    let options = parse_options(arguments)?;
    let data = options
        .data
        .clone()
        .or_else(data_directory)
        .ok_or("User data directory is unavailable")?;
    if options.detach {
        return spawn_detached_worker(
            &data,
            options.node.as_deref(),
            options.host_runtime.as_deref(),
        );
    }
    let result = perform_restart(&options, &data);
    if let Err(error) = &result
        && options.worker
    {
        write_error_log(&data, error);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_restart_flags_and_rejects_invalid_combinations() {
        let root = env::temp_dir();
        let data = root.join("data");
        let node = root.join("node");
        let runtime = root.join("host-runtime.js");
        let parsed = parse_options(&[
            "--detach".into(),
            "--data".into(),
            data.to_string_lossy().into_owned(),
            "--node".into(),
            node.to_string_lossy().into_owned(),
            "--host-runtime".into(),
            runtime.to_string_lossy().into_owned(),
        ])
        .unwrap();
        assert!(parsed.detach);
        assert!(!parsed.worker);
        assert_eq!(parsed.data.as_deref(), Some(data.as_path()));
        assert_eq!(parsed.node.as_deref(), Some(node.as_path()));
        assert_eq!(parsed.host_runtime.as_deref(), Some(runtime.as_path()));

        assert!(parse_options(&["--detach".into(), "--worker".into()]).is_err());
        assert!(parse_options(&["--data".into(), "relative".into()]).is_err());
        assert!(parse_options(&["--unknown".into()]).is_err());
    }

    #[test]
    fn launch_record_round_trips_and_builds_matching_relaunch_command() {
        let root = env::temp_dir().join(format!("codexhost-restart-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let fixture = |name: &str| {
            let path = root.join(name);
            fs::write(&path, "fixture").unwrap();
            path
        };
        let record = RecordedDesktopLaunch {
            launcher: fixture("codexhost"),
            windows_direct: cfg!(target_os = "windows"),
            shim: fixture("codexhost-shim"),
            node: fixture("node"),
            host_runtime: fixture("host-runtime.js"),
            desktop_controller: fixture("controller.js"),
            renderer_extension: fixture("renderer.js"),
            pi: None,
            custom_install_root: None,
            web_service: Some("0".into()),
            console: Some("0".into()),
            dev_version: None,
        };
        write_launch_record(&root, &record).unwrap();
        let loaded = read_valid_launch_record(&root).expect("valid recorded desktop launch");
        assert_eq!(loaded, record);

        let command = build_relaunch_command(
            &record.launcher,
            &root,
            &record.node,
            &record.host_runtime,
            Some(&loaded),
        );
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args.first().map(String::as_str), Some("launch"));
        assert_eq!(
            args.iter().any(|arg| arg == "--windows-direct"),
            cfg!(target_os = "windows")
        );
        assert!(args.windows(2).any(|pair| pair[0] == "--renderer"));
        assert!(
            command
                .get_envs()
                .any(|(key, value)| key == "CODEXHOST_WEB_SERVICE"
                    && value == Some(std::ffi::OsStr::new("0")))
        );

        // Removing a recorded artifact invalidates the record so restart falls back safely.
        fs::remove_file(&record.renderer_extension).unwrap();
        assert!(read_valid_launch_record(&root).is_none());
        let _ = fs::remove_dir_all(&root);
    }
}
