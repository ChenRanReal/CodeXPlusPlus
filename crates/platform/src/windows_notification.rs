use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::Win32::Foundation::{RPC_E_CHANGED_MODE, WIN32_ERROR};
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, REG_SZ, RegCloseKey, RegCreateKeyW, RegSetKeyValueW,
};
use windows::core::{HSTRING, PCWSTR, w};

use crate::PlatformError;
use crate::desktop_notification::build_windows_toast_xml;
use crate::windows_taskbar::{
    APP_MODEL_ID, DISPLAY_NAME, codex_plus_icon_path, path_text, wide_null,
};

struct ComGuard {
    uninitialize: bool,
}

impl ComGuard {
    fn initialize() -> Result<Self, PlatformError> {
        let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if result.is_ok() {
            Ok(Self { uninitialize: true })
        } else if result == RPC_E_CHANGED_MODE {
            Ok(Self {
                uninitialize: false,
            })
        } else {
            Err(PlatformError::Invalid(format!(
                "cannot initialize Windows notifications: {}",
                windows::core::Error::from(result)
            )))
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.uninitialize {
            unsafe { CoUninitialize() };
        }
    }
}

fn check_registry(result: WIN32_ERROR) -> Result<(), PlatformError> {
    result.ok().map_err(|error| {
        PlatformError::Invalid(format!("notification AppUserModelId registry: {error}"))
    })
}

fn set_registry_string(key: HKEY, name: PCWSTR, value: &str) -> Result<(), PlatformError> {
    let data = wide_null(value);
    let result = unsafe {
        RegSetKeyValueW(
            key,
            PCWSTR::null(),
            name,
            REG_SZ.0,
            Some(data.as_ptr().cast()),
            (data.len() * 2) as u32,
        )
    };
    check_registry(result)
}

/// Ensures Windows recognizes `ChenRan.CodeXPlusPlus.Desktop` as a toast sender
/// under HKCU even when no Start Menu shortcut has been created yet.
fn ensure_notification_app_id() {
    let subkey = wide_null(&format!(r"Software\Classes\AppUserModelId\{APP_MODEL_ID}"));
    let mut key = HKEY::default();
    if unsafe { RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(subkey.as_ptr()), &mut key) }.is_err() {
        return;
    }
    let _ = set_registry_string(key, w!("DisplayName"), DISPLAY_NAME);
    if let Some(icon) = codex_plus_icon_path() {
        let _ = set_registry_string(key, w!("IconUri"), &path_text(&icon));
    }
    unsafe {
        let _ = RegCloseKey(key);
    }
}

pub(crate) fn show(title: &str, body: &str) -> Result<(), PlatformError> {
    let _com = ComGuard::initialize()?;
    ensure_notification_app_id();
    let xml = build_windows_toast_xml(title, body);
    let document = XmlDocument::new().map_err(|error| {
        PlatformError::Invalid(format!("cannot create Windows toast XML document: {error}"))
    })?;
    document.LoadXml(&HSTRING::from(xml)).map_err(|error| {
        PlatformError::Invalid(format!("cannot load Windows toast XML: {error}"))
    })?;
    let toast = ToastNotification::CreateToastNotification(&document).map_err(|error| {
        PlatformError::Invalid(format!("cannot create Windows toast notification: {error}"))
    })?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        APP_MODEL_ID,
    ))
    .map_err(|error| {
        PlatformError::Invalid(format!("cannot create Windows toast notifier: {error}"))
    })?;
    notifier.Show(&toast).map_err(|error| {
        PlatformError::Invalid(format!("cannot show Windows toast notification: {error}"))
    })
}
