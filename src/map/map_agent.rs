//! Only the explicit setup command runs an agent. Every turn has the same
//! restrictions, including follow-ups using Rust's reviewed context.
use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(super) fn executable(root: &Path, id: &str) -> Option<PathBuf> {
    let path = crate::setup::map_agent(id)?.canonicalize().ok()?;
    (path.is_file() && !path.starts_with(root.canonicalize().ok()?)).then_some(path)
}

fn arguments<'a>(id: &str, model: &'a str) -> Result<Vec<&'a str>, String> {
    if model.len() > 128
        || !model
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-:/".contains(&c))
    {
        return Err("Select a valid model identifier".into());
    }
    match id {
        "codex" => Ok(vec![
            "exec",
            "--ephemeral",
            "--ignore-user-config",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "-c",
            "features.shell_tool=false",
            "-c",
            "features.unified_exec=false",
            "-c",
            "features.apps=false",
            "-c",
            "features.plugins=false",
            "-c",
            "features.hooks=false",
            "-c",
            "features.multi_agent=false",
            "-c",
            "features.multi_agent_v2=false",
            "-c",
            r#"web_search="disabled""#,
            "--model",
            model,
            "-",
        ]),
        "claude-code" => Ok(vec![
            "-p",
            "--safe-mode",
            "--strict-mcp-config",
            "--tools",
            "",
            "--no-session-persistence",
            "--disable-slash-commands",
            "--output-format",
            "text",
            "--model",
            model,
        ]),
        _ => Err("Choose codex or claude-code".into()),
    }
}

// Aliases can point to different deployments. Only offer levels for exact models
// and a locally installed CLI whose help advertises the flag.
pub(super) fn claude_efforts(root: &Path, model: &str) -> Vec<&'static str> {
    let Some(exe) = executable(root, "claude-code") else { return vec![] };
    supported_efforts(&exe, model)
}

fn supported_efforts(exe: &Path, model: &str) -> Vec<&'static str> {
    let supported = match model {
        "claude-sonnet-4-6" | "claude-opus-4-6" => vec!["low", "medium", "high", "max"],
        "claude-opus-4-7" | "claude-opus-4-8" | "claude-opus-5" | "claude-sonnet-5"
        | "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5" => vec!["low", "medium", "high", "xhigh", "max"],
        _ => return vec![],
    };
    let Ok(bytes) = invoke(exe, &["--help"], "", 5) else { return vec![] };
    let help = String::from_utf8_lossy(&bytes);
    let Some((_, rest)) = help.split_once("--effort") else { return vec![] };
    let flag = rest.split("--").next().unwrap_or("");
    supported.into_iter().filter(|v| flag.split(|c: char| !c.is_ascii_alphabetic()).any(|w| w == *v)).collect()
}

// Resolve the CLI and check its capabilities once per approved scan.
// Each actual invocation still gets a fresh directory and no chat history.
pub(super) struct Session {
    exe: PathBuf,
    args: Vec<String>,
}

impl Session {
    pub fn ask(&self, prompt: &str) -> Result<Vec<u8>, String> {
        invoke(&self.exe, &self.args, prompt, 120)
    }
}

pub(super) fn session(root: &Path, agent: &str, model: &str, effort: Option<&str>) -> Result<Session, String> {
    let mut args = arguments(agent, model)?;
    let exe = executable(root, agent).ok_or("Selected agent CLI unavailable outside the project")?;
    let setting;
    if let Some(level) = effort {
        match agent {
            "codex" if matches!(level, "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra") => {
                setting = format!("model_reasoning_effort=\"{level}\"");
                args.splice(1..1, ["-c", &setting]);
            }
            "claude-code" if supported_efforts(&exe, model).contains(&level) => args.extend(["--effort", level]),
            _ => return Err("Unsupported reasoning effort for this agent or model".into()),
        }
    }
    Ok(Session { exe, args: args.into_iter().map(str::to_owned).collect() })
}

fn invoke(exe: &Path, args: &[impl AsRef<std::ffi::OsStr>], prompt: &str, seconds: u64) -> Result<Vec<u8>, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut input = tempfile::tempfile().map_err(|e| e.to_string())?;
    input
        .write_all(prompt.as_bytes())
        .and_then(|_| input.rewind())
        .map_err(|e| e.to_string())?;
    let mut output = tempfile::tempfile().map_err(|e| e.to_string())?;
    let mut command = Command::new(exe);
    command
        .current_dir(dir.path())
        .args(args)
        .stdin(input)
        .stdout(output.try_clone().map_err(|e| e.to_string())?)
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    // Never echo agent logs, which can include credentials or project data.
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the selected agent")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => {
                return Err("Agent failed. Check CLI version, sign-in and model access.".into());
            }
            Ok(None)
                if start.elapsed() < Duration::from_secs(seconds)
                    && output.metadata().is_ok_and(|m| m.len() <= 65536) =>
            {
                thread::sleep(Duration::from_millis(100))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Agent timed out or exceeded the response limit".into());
            }
        }
    }
    read_answer(&mut output).map_err(|e| e.to_string())
}

fn read_answer(file: &mut File) -> std::io::Result<Vec<u8>> {
    file.rewind()?;
    let mut bytes = vec![];
    file.take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err(std::io::Error::other("Agent response exceeds 64 KiB"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_fixed_agents_and_single_model_arguments() {
        for id in ["codex", "claude-code"] {
            let args = arguments(id, "provider/model.v1").unwrap();
            assert!(
                args.windows(2)
                    .any(|p| p == ["--model", "provider/model.v1"])
            );
            for invalid in ["", "-h", "--foo", "a; echo", "a b", "a\nb"] {
                assert!(arguments(id, invalid).is_err());
            }
        }
        assert!(arguments("./custom", "test").is_err());
    }
}
