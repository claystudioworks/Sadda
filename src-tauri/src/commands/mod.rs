//! Tauri command modules, one per domain. Every command lives in exactly one
//! of these; lib.rs only builds the app and registers them.

pub mod apple;
pub mod library;
pub mod scrobbling;
pub mod search;
pub mod settings;
pub mod soundcloud;
pub mod spotify;
pub mod streaming;
pub mod subsonic;
pub mod system;
pub mod ytm;

// Flat re-export of the domains whose helpers other modules (or lib.rs)
// use, so those call sites keep reading `crate::name` exactly as they did
// when everything lived in lib.rs. Add a line here when a new cross-module
// use appears.
pub(crate) use settings::*;
pub(crate) use spotify::*;
pub(crate) use streaming::*;
pub(crate) use system::*;

#[cfg(test)]
mod tests {
    //! Guards the split itself: every `#[tauri::command]` lives in exactly the
    //! module whose file declares it and is registered in lib.rs under that
    //! path. Adding a command to a module without registering it (or the
    //! reverse) fails here instead of at runtime as "command not found".
    use std::collections::BTreeSet;

    const LIB: &str = include_str!("../lib.rs");

    const MODULES: [(&str, &str); 11] = [
        ("apple", include_str!("apple.rs")),
        ("library", include_str!("library.rs")),
        ("scrobbling", include_str!("scrobbling.rs")),
        ("search", include_str!("search.rs")),
        ("settings", include_str!("settings.rs")),
        ("soundcloud", include_str!("soundcloud.rs")),
        ("spotify", include_str!("spotify.rs")),
        ("streaming", include_str!("streaming.rs")),
        ("subsonic", include_str!("subsonic.rs")),
        ("system", include_str!("system.rs")),
        ("ytm", include_str!("ytm.rs")),
    ];

    /// Names of the fns directly under a `#[tauri::command]` attribute.
    fn commands_in(src: &str) -> Vec<String> {
        let lines: Vec<&str> = src.lines().collect();
        let mut out = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            if !line.trim_start().starts_with("#[tauri::command") {
                continue;
            }
            for next in &lines[i + 1..] {
                let t = next.trim_start();
                if t.starts_with("#[") || t.starts_with("//") {
                    continue;
                }
                let name = t
                    .trim_start_matches("pub ")
                    .trim_start_matches("async ")
                    .strip_prefix("fn ")
                    .and_then(|r| r.split(['(', '<']).next())
                    .expect("a #[tauri::command] must be followed by a fn");
                out.push(name.trim().to_string());
                break;
            }
        }
        out
    }

    #[test]
    fn every_command_is_registered_under_its_own_module() {
        for (module, src) in MODULES {
            let cmds = commands_in(src);
            assert!(!cmds.is_empty(), "commands/{module}.rs declares no command");
            for cmd in cmds {
                let path = format!("commands::{module}::{cmd}");
                assert!(
                    LIB.contains(&path),
                    "{path} is declared but not registered in lib.rs generate_handler!"
                );
            }
        }
    }

    #[test]
    fn every_registered_domain_command_exists_in_its_module() {
        let declared: BTreeSet<String> = MODULES
            .iter()
            .flat_map(|(m, src)| {
                commands_in(src)
                    .into_iter()
                    .map(move |c| format!("commands::{m}::{c}"))
            })
            .collect();
        for token in LIB.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == ':')) {
            if token.starts_with("commands::") && token.matches("::").count() == 2 {
                assert!(
                    declared.contains(token),
                    "{token} is registered but no module declares it"
                );
            }
        }
    }

    #[test]
    fn a_command_is_registered_only_once() {
        let mut seen = BTreeSet::new();
        for token in LIB.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == ':')) {
            if token.starts_with("commands::") && token.matches("::").count() == 2 {
                assert!(
                    seen.insert(token.to_string()),
                    "{token} is registered twice"
                );
            }
        }
    }

    #[test]
    fn lib_rs_keeps_no_command_of_its_own() {
        assert!(
            !LIB.contains("#[tauri::command"),
            "lib.rs is builder + registration only: move the command into commands/<domain>.rs"
        );
    }
}
