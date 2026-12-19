//! Scan-specific discovery. An installed desktop UI or a Windows shell shim
//! alone does not provide a non-interactive agent.
use super::discovery::{self, AGY, DESKTOP, GEMINI};
use std::path::{Path, PathBuf};

pub(crate) struct Program {
    pub exe: PathBuf,
    pub script: Option<PathBuf>,
    pub desktop: bool,
}

fn outside(path: &Path, roots: &[&Path]) -> bool {
    path.is_absolute()
        && path.is_file()
        && roots
            .iter()
            .all(|root| root.canonicalize().is_ok_and(|dir| !path.starts_with(dir)))
}

pub(crate) fn desktop(roots: &[&Path]) -> bool {
    DESKTOP
        .discover()
        .and_then(|path| path.canonicalize().ok())
        .is_some_and(|path| outside(&path, roots))
}

pub(crate) fn find(id: &str, roots: &[&Path]) -> Option<Program> {
    let agent = match id {
        "codex" | "claude-code" => discovery::AGENTS.into_iter().find(|a| a.id == id)?,
        "gemini" => GEMINI,
        "antigravity-cli" => AGY,
        _ => return None,
    };
    let native = agent.discover_matching(|file| {
        if !file.is_absolute()
            || cfg!(windows)
                && !file
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        {
            return false;
        }
        #[cfg(windows)]
        if id == "claude-code"
            && file
                .parent()
                .is_some_and(|p| p.ends_with("Microsoft/WindowsApps"))
        {
            // This alias can open the Claude Desktop GUI instead of Claude Code.
            return false;
        }
        file.canonicalize().is_ok_and(|p| outside(&p, roots))
    });
    #[cfg(windows)]
    if native
        .as_ref()
        .is_none_or(|file| file.ends_with("app/resources/codex.exe"))
        && let Some(npm) = windows_npm(agent, roots)
    {
        return Some(npm);
    }
    if let Some(file) = native {
        let exe = file.canonicalize().ok()?;
        if !outside(&exe, roots) {
            return None;
        }
        let desktop = discovery::in_desktop_app(&exe)
            || cfg!(windows) && id == "codex" && exe.ends_with("app/resources/codex.exe");
        return Some(Program {
            exe,
            script: None,
            desktop,
        });
    }
    #[cfg(windows)]
    if id == "claude-code" {
        return windows_claude(roots);
    }
    None
}

#[cfg(windows)]
fn windows_claude(roots: &[&Path]) -> Option<Program> {
    let mut builds = Vec::new();
    for (base, dir) in [
        ("APPDATA", "Claude/claude-code"),
        ("LOCALAPPDATA", "Claude-Data/claude-code"),
    ] {
        let Some(base) = std::env::var_os(base) else {
            continue;
        };
        let versions = PathBuf::from(base).join(dir);
        if !versions.is_absolute() {
            continue;
        }
        for entry in std::fs::read_dir(versions).into_iter().flatten().flatten() {
            let Some(version) = entry.file_name().to_str().and_then(|s| {
                s.split('.')
                    .map(|v| v.parse::<u32>().ok())
                    .collect::<Option<Vec<_>>>()
            }) else {
                continue;
            };
            if let Ok(exe) = entry.path().join("claude.exe").canonicalize()
                && outside(&exe, roots)
            {
                builds.push((version, exe));
            }
        }
    }
    let (_, exe) = builds.into_iter().max()?;
    Some(Program {
        exe,
        script: None,
        desktop: true,
    })
}

// Never parse or execute a .cmd, .bat or .ps1 shim. Only use the known entry
// points shipped by the corresponding npm package next to the shim.
#[cfg(windows)]
fn windows_npm(agent: discovery::Agent, roots: &[&Path]) -> Option<Program> {
    let entries: Vec<String> = match agent.id {
        "gemini" => vec![
            "@google/gemini-cli/bundle/gemini.js".into(),
            "@google/gemini-cli/dist/index.js".into(),
        ],
        "claude-code" => vec!["@anthropic-ai/claude-code/bin/claude.exe".into()],
        "codex" => {
            let (arch, target) = if cfg!(target_arch = "aarch64") {
                ("arm64", "aarch64")
            } else {
                ("x64", "x86_64")
            };
            let suffix = format!("vendor/{target}-pc-windows-msvc/bin/codex.exe");
            vec![
                format!("@openai/codex/node_modules/@openai/codex-win32-{arch}/{suffix}"),
                format!("@openai/codex-win32-{arch}/{suffix}"),
                format!("@openai/codex/{suffix}"),
            ]
        }
        _ => return None,
    };
    let entry = |file: &Path| {
        let modules = file.parent()?.join("node_modules");
        // Check the canonical target, but pass the normal absolute path to
        // Node. Its module loader rejects Windows verbatim drive paths.
        entries
            .iter()
            .map(|path| modules.join(path))
            .find(|path| path.canonicalize().is_ok_and(|p| outside(&p, roots)))
    };
    let shim = agent.discover_matching(|file| file.is_absolute() && entry(file).is_some())?;
    let script = entry(&shim)?;
    if agent.id != "gemini" {
        return Some(Program {
            exe: script,
            script: None,
            desktop: false,
        });
    }
    let dir = shim.parent()?;
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let exe = std::iter::once(dir.to_owned())
        .chain(std::env::split_paths(&paths))
        .filter(|p| p.is_absolute())
        .filter_map(|p| p.join("node.exe").canonicalize().ok())
        .find(|p| outside(p, roots))?;
    Some(Program {
        exe,
        script: Some(script),
        desktop: false,
    })
}
