//! Native OS desktop notifications (Windows Notification Center, macOS Notification Center, Linux desktop notifications).

use crate::PlatformError;

#[cfg(target_os = "macos")]
use std::process::Command;
#[cfg(target_os = "linux")]
use std::process::Command;

/// Sends a notification to the current user's OS notification center.
pub fn show_desktop_notification(title: &str, body: &str) -> Result<(), PlatformError> {
    let title = title.trim();
    let body = body.trim();
    if title.is_empty() || body.is_empty() {
        return Err(PlatformError::Invalid(
            "desktop notification requires a non-empty title and body".into(),
        ));
    }

    #[cfg(target_os = "windows")]
    {
        crate::windows_notification::show(title, body)
    }

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv)",
                "-e",
                "end run",
                "--",
                title,
                body,
            ])
            .status()
            .map_err(PlatformError::Io)?;
        if !status.success() {
            return Err(PlatformError::Invalid(format!(
                "osascript notification exited with {status}"
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let status = Command::new("notify-send")
            .args(["--app-name=CodeX++", "--", title, body])
            .status()
            .map_err(PlatformError::Io)?;
        if !status.success() {
            return Err(PlatformError::Invalid(format!(
                "notify-send exited with {status}"
            )));
        }
        Ok(())
    }
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn build_windows_toast_xml(title: &str, body: &str) -> String {
    let title = escape_xml_text(title);
    let body = escape_xml_text(body);
    format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{title}</text><text>{body}</text></binding></visual></toast>"
    )
}

#[cfg(any(target_os = "windows", test))]
fn escape_xml_text(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            '\t' | '\n' | '\r' => escaped.push(character),
            c if c.is_control() => {}
            c => escaped.push(c),
        }
    }
    escaped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_escaped_toast_xml_and_strips_control_characters() {
        let xml = build_windows_toast_xml("CLI <Auto> & \"Update\"", "已更新 Pi\0 & 'Grok'\n完成");
        assert_eq!(
            xml,
            "<toast><visual><binding template=\"ToastGeneric\"><text>CLI &lt;Auto&gt; &amp; &quot;Update&quot;</text><text>已更新 Pi &amp; &apos;Grok&apos;\n完成</text></binding></visual></toast>"
        );
    }
}
