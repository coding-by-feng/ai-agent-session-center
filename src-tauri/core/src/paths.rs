//! Lite Plus's own data folder (docs/plans/lite-plus.md §5, decision D3): never Full's or Lite's.

/// The folder name under the platform's app-data root.
pub const DATA_FOLDER_NAME: &str = "ai-agent-session-center-liteplus";

/// Where Lite Plus keeps sessions.db and server-config.json. An explicit override (tests, a scratch
/// launch) wins; otherwise the platform's app-data root, like Electron's `userData`.
pub fn data_dir(
    os: &str,
    home: &str,
    appdata: Option<&str>,
    xdg_config: Option<&str>,
    override_dir: Option<&str>,
) -> String {
    if let Some(dir) = non_empty(override_dir) {
        return dir.to_string();
    }
    match os {
        "macos" => format!("{home}/Library/Application Support/{DATA_FOLDER_NAME}"),
        "windows" => {
            let root = non_empty(appdata)
                .map_or_else(|| format!(r"{home}\AppData\Roaming"), str::to_string);
            format!(r"{root}\{DATA_FOLDER_NAME}")
        }
        _ => {
            let root =
                non_empty(xdg_config).map_or_else(|| format!("{home}/.config"), str::to_string);
            format!("{root}/{DATA_FOLDER_NAME}")
        }
    }
}

fn non_empty(v: Option<&str>) -> Option<&str> {
    v.filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_uses_application_support() {
        assert_eq!(
            data_dir("macos", "/Users/k", None, None, None),
            "/Users/k/Library/Application Support/ai-agent-session-center-liteplus"
        );
    }

    #[test]
    fn windows_uses_appdata() {
        assert_eq!(
            data_dir(
                "windows",
                r"C:\Users\k",
                Some(r"C:\Users\k\AppData\Roaming"),
                None,
                None
            ),
            r"C:\Users\k\AppData\Roaming\ai-agent-session-center-liteplus"
        );
    }

    #[test]
    fn linux_uses_xdg_config_then_dot_config() {
        assert_eq!(
            data_dir("linux", "/home/k", None, Some("/x"), None),
            "/x/ai-agent-session-center-liteplus"
        );
        assert_eq!(
            data_dir("linux", "/home/k", None, None, None),
            "/home/k/.config/ai-agent-session-center-liteplus"
        );
        assert_eq!(
            data_dir("linux", "/home/k", None, Some(""), None),
            "/home/k/.config/ai-agent-session-center-liteplus"
        );
    }

    #[test]
    fn never_the_full_or_lite_folder() {
        for os in ["macos", "linux"] {
            let d = data_dir(os, "/h", None, None, None);
            assert!(d.ends_with("-liteplus"), "{d}");
        }
    }

    #[test]
    fn an_override_wins() {
        assert_eq!(
            data_dir("macos", "/Users/k", None, None, Some("/tmp/scratch")),
            "/tmp/scratch"
        );
        assert_eq!(
            data_dir("macos", "/Users/k", None, None, Some("")),
            "/Users/k/Library/Application Support/ai-agent-session-center-liteplus"
        );
    }
}
