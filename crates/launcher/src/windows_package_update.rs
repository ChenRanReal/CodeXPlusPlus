//! Store updates delete the previous package directory without stopping
//! processes that were started from it. Those processes block the next AppX
//! activation, so a launch releases them before creating the new Desktop.

use std::error::Error;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use codexplus_platform::{
    PlatformError, StalePackageProcess, process_has_ancestor, stale_codex_package_processes,
    terminate_process_by_id,
};

use crate::host_service;
use crate::startup_record;
use crate::startup_trace;

pub(crate) fn activation_blocked_by_replaced_package(error: &PlatformError) -> bool {
    let text = error.to_string();
    text.contains("0x800704C7") || text.contains("0x80070020")
}

/// Stops a Shared Host that still owns the previous package, then ends any
/// package binaries that remain. Returns whether anything was released.
pub(crate) fn release_replaced_codex_package(
    install_root: &Path,
    node: &Path,
    host_runtime: &Path,
) -> Result<bool, Box<dyn Error>> {
    let scan = stale_codex_package_processes(install_root)?;
    if scan.processes.is_empty() {
        return Ok(false);
    }
    startup_trace("releasing the previous Codex Desktop package");
    if let Some(data) = startup_record::data_directory()
        && let Some(host_id) = host_service::running_host_process_id(&data)
        && scan
            .processes
            .iter()
            .any(|process| process_has_ancestor(process.id, &[host_id], &scan.parents))
        && node.is_absolute()
        && host_runtime.is_absolute()
        && data.is_absolute()
    {
        let arguments = vec![
            "stop".to_string(),
            "--node".to_string(),
            node.to_string_lossy().into_owned(),
            "--host-runtime".to_string(),
            host_runtime.to_string_lossy().into_owned(),
            "--data".to_string(),
            data.to_string_lossy().into_owned(),
        ];
        if let Err(error) = host_service::run(&arguments) {
            eprintln!(
                "codexplus launcher: Shared Host did not stop after the Codex Desktop update: {error}"
            );
        }
    }
    let started = Instant::now();
    let mut remaining = stale_codex_package_processes(install_root)?.processes;
    while !remaining.is_empty() && started.elapsed() < Duration::from_secs(5) {
        for process in &remaining {
            if process.id != std::process::id() {
                let _ = terminate_process_by_id(process.id);
            }
        }
        thread::sleep(Duration::from_millis(100));
        remaining = stale_codex_package_processes(install_root)?.processes;
    }
    if !remaining.is_empty() {
        return Err(still_running(&remaining).into());
    }
    Ok(true)
}

fn still_running(processes: &[StalePackageProcess]) -> String {
    let listed = processes
        .iter()
        .take(3)
        .map(|process| format!("PID {} {}", process.id, process.executable.display()))
        .collect::<Vec<_>>()
        .join("; ");
    format!(
        "Codex Desktop was updated, but a process from the previous package is still running: {listed}"
    )
}
