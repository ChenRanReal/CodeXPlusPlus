#![forbid(unsafe_code)]
// Desktop starts this proxy directly, including the debug build used by the
// local launch window, so it must not be a console program.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::process;

fn main() {
    let exit_code = match codexplus_shim::run_from_environment() {
        Ok(code) => code,
        Err(error) => {
            eprintln!("codexplus shim: {error}");
            1
        }
    };
    process::exit(exit_code);
}
