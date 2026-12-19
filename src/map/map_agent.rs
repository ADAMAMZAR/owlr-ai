//! Only the explicit setup command runs an agent. Every turn has the same
//! restrictions, including follow-ups using Rust's reviewed context.
mod google;
mod output;

use crate::setup::scan::{self, Program};
use std::{
    collections::BTreeMap,
    io::{self, BufRead, Read, Seek, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

// Advertise the pipe separately. Only the editor knows which model APIs and
// extensions are actually available in this window.
pub(super) const EDITORS: [&str; 3] = ["codex-ide", "claude-code-ide", "gemini-ide"];
pub(super) struct Available {
    pub agents: Vec<&'static str>,
    pub sources: BTreeMap<&'static str, &'static str>,
    pub antigravity: bool,
}

pub(super) fn available(roots: &[&Path]) -> Available {
    let mut agents = Vec::new();
    let mut sources = BTreeMap::new();
    for id in ["codex", "claude-code", "antigravity-cli", "gemini"] {
        if let Some(program) = scan::find(id, roots) {
            agents.push(id);
            let source = if id == "antigravity-cli"
                && program.exe.parent().is_some_and(|p| p.ends_with(".gemini/bin"))
            {
                "extension"
            } else if program.desktop {
                "desktop"
            } else {
                "cli"
            };
            sources.insert(id, source);
        }
    }
    Available { agents, sources, antigravity: scan::desktop(roots) }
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
            "--json",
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
            "json",
            "--model",
            model,
        ]),
        "gemini" if model == "auto" || model.starts_with("gemini-") => Ok(vec![
            "--extensions", "none", "--output-format", "json", "--model", model,
        ]),
        "antigravity-cli" if model.starts_with("gemini-") => Ok(vec![
            "--input-format", "stream-json", "--output-format", "stream-json",
            "--disable-slash-commands", "--settings", google::SETTINGS, "--model", model,
        ]),
        _ => Err("Choose a supported scan agent and model.".into()),
    }
}

// Aliases can point to different deployments. Only offer levels for exact models
// and a locally installed CLI whose help advertises the flag.
pub(super) fn claude_efforts(roots: &[&Path], model: &str) -> Vec<&'static str> {
    let Some(exe) = scan::find("claude-code", roots) else { return vec![] };
    supported_efforts(&exe, model)
}

fn supported_efforts(exe: &Program, model: &str) -> Vec<&'static str> {
    let supported = match model {
        "claude-sonnet-4-6" | "claude-opus-4-6" => vec!["low", "medium", "high", "max"],
        "claude-opus-4-7" | "claude-opus-4-8" | "claude-opus-5" | "claude-sonnet-5"
        | "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5" => vec!["low", "medium", "high", "xhigh", "max"],
        _ => return vec![],
    };
    let Ok(bytes) = invoke(exe, &["--help"], "", 5, "") else { return vec![] };
    let help = String::from_utf8_lossy(&bytes);
    let Some((_, rest)) = help.split_once("--effort") else { return vec![] };
    let flag = rest.split("--").next().unwrap_or("");
    supported.into_iter().filter(|v| flag.split(|c: char| !c.is_ascii_alphabetic()).any(|w| w == *v)).collect()
}

// Only external CLIs need an executable. Each invocation gets a fresh directory.
enum Backend {
    Cli { exe: Program, args: Vec<String>, agent: String },
    Antigravity(google::Antigravity),
    Editor,
}

pub(super) struct Session {
    backend: Backend,
    total_tokens: Option<u64>,
}

impl Session {
    fn new(backend: Backend) -> Self {
        Self { backend, total_tokens: Some(0) }
    }

    pub fn ask(&mut self, prompt: &str) -> Result<Vec<u8>, String> {
        let reply = match &self.backend {
            Backend::Cli { exe, args, agent } => {
                output::parse(agent, &invoke(exe, args, prompt, 120, agent)?)?
            }
            Backend::Antigravity(agy) => agy.ask(prompt)?,
            Backend::Editor => output::Reply {
                bytes: editor_turn(prompt, io::stdin().lock(), io::stdout().lock())?,
                tokens: None,
            },
        };
        Ok(self.record(reply))
    }

    fn record(&mut self, reply: output::Reply) -> Vec<u8> {
        // A missing count in even one round makes the full scan total unknown.
        self.total_tokens = self.total_tokens.and_then(|sum| sum.checked_add(reply.tokens?));
        reply.bytes
    }

    pub fn add_usage(&self, status: &mut serde_json::Value) {
        if let Some(total) = self.total_tokens {
            status["totalTokens"] = total.into();
        }
    }
}

// One request and one compact JSON answer per line. The final status is still
// emitted by the scan itself, after validating every answer and rechecking inputs.
fn editor_turn(prompt: &str, input: impl BufRead, mut output: impl Write) -> Result<Vec<u8>, String> {
    writeln!(output, "{}", serde_json::json!({"prompt": prompt}))
        .and_then(|_| output.flush())
        .map_err(|_| "Could not reach the editor for the assisted scan")?;
    let mut bytes = Vec::new();
    input.take(65537).read_until(b'\n', &mut bytes)
        .map_err(|_| "Could not read the editor's answer")?;
    if bytes.pop() != Some(b'\n') {
        return Err("Missing or oversized editor answer. Expected at most 64 KiB.".into());
    }
    Ok(bytes)
}

pub(super) fn session(roots: &[&Path], agent: &str, model: &str, effort: Option<&str>) -> Result<Session, String> {
    if EDITORS.contains(&agent) {
        return if agent.strip_suffix("-ide") == Some(model) && effort.is_none() {
            Ok(Session::new(Backend::Editor))
        } else {
            Err("Choose a supported model in the editor.".into())
        };
    }
    let mut args = arguments(agent, model)?;
    let exe = scan::find(agent, roots).ok_or("Selected agent CLI unavailable outside the project")?;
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
    let args = args.into_iter().map(str::to_owned).collect();
    if agent == "antigravity-cli" {
        return Ok(Session::new(Backend::Antigravity(google::Antigravity::new(exe, args)?)));
    }
    Ok(Session::new(Backend::Cli { exe, args, agent: agent.into() }))
}

pub(super) fn agy_models(roots: &[&Path]) -> Vec<String> {
    let Some(agy) = scan::find("antigravity-cli", roots) else { return vec![] };
    let Ok(bytes) = google::models(&agy) else { return vec![] };
    String::from_utf8_lossy(&bytes).lines().filter_map(|line| line.split_whitespace().next())
        .filter(|model| arguments("antigravity-cli", model).is_ok()).take(100).map(str::to_owned).collect()
}

fn invoke(exe: &Program, args: &[impl AsRef<std::ffi::OsStr>], prompt: &str, seconds: u64, agent: &str) -> Result<Vec<u8>, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut command = Command::new(&exe.exe);
    command.args(&exe.script).args(args);
    // Machine-readable events include metadata. The decoded answer still has a 64 KiB limit.
    let limit = if agent.is_empty() { 65536 } else { 2 << 20 };
    if agent == "gemini" {
        let policy = dir.path().join("scan.toml");
        std::fs::write(&policy, google::POLICY).map_err(|_| "Cannot prepare the scan policy.")?;
        command.arg("--admin-policy").arg(policy);
    }
    let mut input = tempfile::tempfile().map_err(|e| e.to_string())?;
    input
        .write_all(prompt.as_bytes())
        .and_then(|_| input.rewind())
        .map_err(|e| e.to_string())?;
    let mut output = tempfile::tempfile().map_err(|e| e.to_string())?;
    command
        .current_dir(dir.path())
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
                    && output.metadata().is_ok_and(|m| m.len() <= limit) =>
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
    output.rewind().map_err(|e| e.to_string())?;
    let mut bytes = vec![];
    output.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("Agent response exceeds the scan limit.".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn editor_accepts_one_bounded_answer_per_request() {
        let mut output = vec![];
        let mut replies = &b"{}\n{\"inspect\":[]}\n"[..];
        let prompt = "line one\n\"two\"";
        assert_eq!(editor_turn(prompt, &mut replies, &mut output).unwrap(), b"{}");
        assert_eq!(output.iter().filter(|&&b| b == b'\n').count(), 1);
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&output).unwrap()["prompt"], prompt);
        assert_eq!(editor_turn("next", &mut replies, &mut output).unwrap(), br#"{"inspect":[]}"#);
        assert!(editor_turn("cancel", &mut replies, &mut output).is_err());
        assert!(editor_turn("partial", &b"{}"[..], &mut output).is_err());
        let mut large = vec![b' '; 65537];
        large.push(b'\n');
        assert!(editor_turn("large", &large[..], &mut output).is_err());
        assert!(session(&[Path::new(".")], "gemini-ide", "gemini", Some("high")).is_err());
        assert!(session(&[Path::new(".")], "gemini-ide", "--flag", None).is_err());
    }

    #[test]
    fn scan_routes_pin_the_provider_and_constrain_google_tools() {
        assert!(arguments("codex", "test").unwrap().contains(&"--json"));
        for id in ["claude-code", "gemini"] {
            assert!(arguments(id, "gemini-test").unwrap().windows(2).any(|p| p == ["--output-format", "json"]));
        }
        for id in EDITORS {
            let provider = id.strip_suffix("-ide").unwrap();
            assert!(session(&[], id, provider, None).is_ok());
            assert!(session(&[], id, "unrelated", None).is_err());
        }
        assert!(arguments("gemini", "auto").is_ok());
        assert!(arguments("antigravity-cli", "auto").is_err());
        for id in ["gemini", "antigravity-cli"] {
            let args = arguments(id, "gemini-test").unwrap();
            assert!(args.windows(2).any(|p| p == ["--model", "gemini-test"]));
            assert!(!args.iter().any(|arg| arg.contains("skip-permissions") || *arg == "--yolo"));
            assert!(arguments(id, "claude").is_err());
            assert!(arguments(id, "gemini-; command").is_err());
        }
    }

    #[test]
    fn scan_totals_include_all_rounds_or_remain_unavailable() {
        for (rounds, expected) in [
            ([Some(42), Some(3), Some(11)], Some(56)),
            ([Some(42), None, Some(11)], None),
            ([Some(u64::MAX), Some(1), Some(0)], None),
        ] {
            let mut session = Session::new(Backend::Editor);
            for tokens in rounds {
                session.record(output::Reply { bytes: vec![], tokens });
            }
            let mut status = serde_json::json!({"initialized":true});
            session.add_usage(&mut status);
            assert_eq!(status.get("totalTokens").map(|v| v.as_u64().unwrap()), expected);
        }
    }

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
