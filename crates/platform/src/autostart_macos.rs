use std::fs;
use std::path::PathBuf;

use plist::Value;

use super::{home, launch_agent, read_file, remove_file, validate_arguments};
use crate::PlatformError;

const LABEL: &str = "ai.bytepioneer.codexplus.autostart";
const APP_LABEL: &str = "ai.bytepioneer.codexplus.app";

fn agent_path(label: &str) -> Result<PathBuf, PlatformError> {
    Ok(home()?.join(format!("Library/LaunchAgents/{label}.plist")))
}

pub(super) fn read() -> Result<Option<String>, PlatformError> {
    read_file(&agent_path(LABEL)?)
}

pub(super) fn read_app() -> Result<Option<String>, PlatformError> {
    read_file(&agent_path(APP_LABEL)?)
}

pub(super) fn validate(content: &str) -> Result<(), PlatformError> {
    let value = Value::from_reader_xml(content.as_bytes())
        .map_err(|error| PlatformError::Invalid(format!("invalid autostart plist: {error}")))?;
    let dictionary = value
        .as_dictionary()
        .ok_or_else(|| PlatformError::Invalid("autostart plist is not a dictionary".into()))?;
    let arguments = dictionary
        .get("ProgramArguments")
        .and_then(Value::as_array)
        .and_then(|values| {
            values
                .iter()
                .map(|value| value.as_string().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        })
        .ok_or_else(|| PlatformError::Invalid("invalid autostart ProgramArguments".into()))?;
    validate_arguments(&arguments)
}

pub(super) fn render(arguments: &[String]) -> Result<String, PlatformError> {
    Ok(launch_agent(LABEL, arguments))
}

pub(super) fn render_app(arguments: &[String]) -> Result<String, PlatformError> {
    Ok(launch_agent(APP_LABEL, arguments))
}

fn write_agent(label: &str, content: &str) -> Result<(), PlatformError> {
    let path = agent_path(label)?;
    fs::create_dir_all(path.parent().expect("LaunchAgents directory"))?;
    // No bootstrap: RunAtLoad is for the next login, not for toggling this setting.
    fs::write(path, content)?;
    Ok(())
}

pub(super) fn write(content: &str) -> Result<(), PlatformError> {
    write_agent(LABEL, content)
}

pub(super) fn write_app(content: &str) -> Result<(), PlatformError> {
    write_agent(APP_LABEL, content)
}

pub(super) fn remove() -> Result<(), PlatformError> {
    remove_file(&agent_path(LABEL)?)
}

pub(super) fn remove_app() -> Result<(), PlatformError> {
    remove_file(&agent_path(APP_LABEL)?)
}
