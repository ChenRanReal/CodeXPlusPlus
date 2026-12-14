use std::mem::size_of;

use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, REG_EXPAND_SZ, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_DWORD,
    RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegGetValueW, RegOpenKeyExW,
};
use windows::core::{PCWSTR, PWSTR, w};

use super::{
    run_value_launches_codex_desktop, startup_approved_enabled, startup_task_state_enabled,
};

const SYSTEM_APP_DATA: PCWSTR = w!(
    "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData"
);
const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const APPROVED_KEY: PCWSTR =
    w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");
const PACKAGE_PREFIX: &str = "OpenAI.Codex_";

pub(super) fn enabled() -> bool {
    startup_tasks_enabled() || run_key_enabled()
}

struct OpenKey(HKEY);

impl Drop for OpenKey {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }
}

fn open_key(parent: HKEY, subkey: PCWSTR) -> Option<OpenKey> {
    let mut key = HKEY::default();
    let result = unsafe { RegOpenKeyExW(parent, subkey, Some(0), KEY_READ, &mut key) };
    result.ok().ok()?;
    Some(OpenKey(key))
}

fn subkey_names(key: HKEY) -> Vec<String> {
    let mut names = Vec::new();
    for index in 0..512 {
        let mut buffer = [0u16; 256];
        let mut length = buffer.len() as u32;
        let result = unsafe {
            RegEnumKeyExW(
                key,
                index,
                Some(PWSTR(buffer.as_mut_ptr())),
                &mut length,
                None,
                None,
                None,
                None,
            )
        };
        if result == ERROR_NO_MORE_ITEMS {
            break;
        }
        if result == ERROR_MORE_DATA || result.ok().is_err() {
            break;
        }
        let Ok(name) = String::from_utf16(&buffer[..length as usize]) else {
            continue;
        };
        names.push(name);
    }
    names
}

fn dword_value(key: HKEY, subkey: PCWSTR, name: PCWSTR) -> Option<u32> {
    let mut data = 0u32;
    let mut size = size_of::<u32>() as u32;
    let result = unsafe {
        RegGetValueW(
            key,
            subkey,
            name,
            RRF_RT_REG_DWORD,
            None,
            Some((&mut data as *mut u32).cast()),
            Some(&mut size),
        )
    };
    result.ok().ok()?;
    Some(data)
}

fn startup_tasks_enabled() -> bool {
    let Some(root) = open_key(HKEY_CURRENT_USER, SYSTEM_APP_DATA) else {
        return false;
    };
    for family_name in subkey_names(root.0) {
        if !family_name.starts_with(PACKAGE_PREFIX) {
            continue;
        }
        let family = windows::core::HSTRING::from(&family_name);
        let Some(family_key) = open_key(root.0, PCWSTR(family.as_ptr())) else {
            continue;
        };
        for task_name in subkey_names(family_key.0) {
            let task_key = windows::core::HSTRING::from(&task_name);
            let task_ptr = PCWSTR(task_key.as_ptr());
            let Some(state) = dword_value(family_key.0, task_ptr, w!("State")) else {
                continue;
            };
            // UserEnabledStartupOnce is written with the StartupTask, which
            // distinguishes it from other AppModel state values.
            if dword_value(family_key.0, task_ptr, w!("UserEnabledStartupOnce")).is_none() {
                continue;
            }
            if startup_task_state_enabled(state) {
                return true;
            }
        }
    }
    false
}

enum Approval {
    Absent,
    Enabled,
    Disabled,
}

fn approval(name: &str) -> Approval {
    let name = windows::core::HSTRING::from(name);
    let mut size = 0u32;
    let probe = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            APPROVED_KEY,
            PCWSTR(name.as_ptr()),
            RRF_RT_REG_BINARY,
            None,
            None,
            Some(&mut size),
        )
    };
    if probe == ERROR_FILE_NOT_FOUND {
        return Approval::Absent;
    }
    if (probe != ERROR_MORE_DATA && probe.ok().is_err()) || size == 0 {
        return Approval::Disabled;
    }
    let mut buffer = vec![0u8; size as usize];
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            APPROVED_KEY,
            PCWSTR(name.as_ptr()),
            RRF_RT_REG_BINARY,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if result.ok().is_err() {
        return Approval::Disabled;
    }
    buffer.truncate(size as usize);
    if startup_approved_enabled(Some(&buffer)) {
        Approval::Enabled
    } else {
        Approval::Disabled
    }
}

fn run_key_enabled() -> bool {
    let Some(key) = open_key(HKEY_CURRENT_USER, RUN_KEY) else {
        return false;
    };
    for index in 0..512 {
        let mut name_buffer = [0u16; 256];
        let mut name_length = name_buffer.len() as u32;
        let mut kind = 0u32;
        let mut data = vec![0u16; 2048];
        let mut data_size = (data.len() * 2) as u32;
        let result = unsafe {
            RegEnumValueW(
                key.0,
                index,
                Some(PWSTR(name_buffer.as_mut_ptr())),
                &mut name_length,
                None,
                Some(&mut kind),
                Some(data.as_mut_ptr().cast()),
                Some(&mut data_size),
            )
        };
        if result == ERROR_NO_MORE_ITEMS {
            break;
        }
        if result == ERROR_MORE_DATA || result.ok().is_err() {
            continue;
        }
        if kind != REG_SZ.0 && kind != REG_EXPAND_SZ.0 {
            continue;
        }
        let Ok(name) = String::from_utf16(&name_buffer[..name_length as usize]) else {
            continue;
        };
        let chars = (data_size as usize / 2).min(data.len());
        let end = data[..chars]
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(chars);
        let Ok(command) = String::from_utf16(&data[..end]) else {
            continue;
        };
        if !run_value_launches_codex_desktop(&name, &command) {
            continue;
        }
        if !matches!(approval(&name), Approval::Disabled) {
            return true;
        }
    }
    false
}
