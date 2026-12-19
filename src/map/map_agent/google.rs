mod history;

use super::{Program, output::Reply};
use serde_json::{Value, json};
use std::cell::Cell;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

// These restrictions last for one process. Never edit Google or IDE settings.
pub(super) const POLICY: &str = r#"[[rule]]
toolName = "*"
decision = "deny"
priority = 999
"#;

pub(super) const SETTINGS: &str = r#"{"agentMode":"","toolPermission":"strict","permissions":{"deny":["command(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)","download_url(*)","mcp(*)"]}}"#;

pub(in crate::map) struct Antigravity {
    exe: Program,
    args: Vec<String>,
    structured: bool,
    can_clean: bool,
    warned: Cell<bool>,
}

// A follow-up may return just additions or {}. Workspace rounds wrap these
// choices in repositories, but later pages can be individual reviews again.
// The review code checks the required fields, indices and budgets per round.
fn schema() -> String {
    let ids = json!({"type":"array","items":{"type":"integer","minimum":0}});
    let objects = json!({"type":"array","items":{"type":"object"}});
    let mut choices = json!({
        "type":"object", "additionalProperties":false,
        "properties":{
            "components":objects, "httpClients":ids, "httpWrappers":ids,
            "profile":{"type":"string"}, "architecture":{"type":"string"},
            "stacks":objects, "responsibilities":objects, "api":{"type":"object"},
            "registrations":ids, "containers":objects, "inspect":ids, "proposals":objects
        }
    });
    let repositories = json!({"type":"array","items":{
        "type":"object","required":["root","choices"],"additionalProperties":false,
        "properties":{"root":{"type":"integer","minimum":0},
            "choices":choices,"workspaceRole":{"type":"string"}}
    }});
    choices["properties"]["repositories"] = repositories;
    choices.to_string()
}

fn configure(args: &mut Vec<String>, help: &str) -> Result<bool, String> {
    let has = |flag| help.split_whitespace().any(|word| word == flag);
    if ![
        "--input-format",
        "--output-format",
        "--settings",
        "--disable-slash-commands",
        "--model",
    ]
    .into_iter()
    .all(has)
    {
        return Err(
            "Update Antigravity to a version that supports restricted headless scans.".into(),
        );
    }
    if has("--no-server") {
        args.push("--no-server".into());
    }
    if has("--print-timeout") {
        args.extend(["--print-timeout".into(), "120s".into()]);
    }
    let structured = has("--json-schema");
    if structured {
        args.extend(["--json-schema".into(), schema()]);
    }
    Ok(structured)
}

pub(super) fn models(exe: &Program) -> Result<Vec<u8>, String> {
    command(exe, &["models"], 8)
}

impl Antigravity {
    pub fn new(exe: Program, mut args: Vec<String>) -> Result<Self, String> {
        let help = command(&exe, &["--help"], 5)?;
        let structured = configure(&mut args, &String::from_utf8_lossy(&help))?;
        let can_clean = history::supported(&exe);
        Ok(Self {
            exe,
            args,
            structured,
            can_clean,
            warned: Cell::new(false),
        })
    }

    pub(super) fn ask(&self, prompt: &str) -> Result<Reply, String> {
        // Stream input selects headless mode. EOF after one user event ends
        // the session. No prompt, project path or answer file in the arguments.
        let mut input = json!({"event":"user","message":{"content":prompt}})
            .to_string()
            .into_bytes();
        input.push(b'\n');
        let turn = run(&self.exe, &self.args, input, 150, 2 << 20);
        // A failed turn can still have saved the inventory. Clean up after
        // the process exits, before checking its exit code or model answer.
        let removed = self.can_clean
            && turn
                .as_ref()
                .is_ok_and(|output| history::remove(&self.exe, &output.bytes, output.dir.path()));
        if !removed && !self.warned.replace(true) {
            eprintln!(
                "owlr-scan antigravity-history Some scan conversations may remain in Antigravity history."
            );
        }
        answer(&turn?.checked()?, self.structured)
    }
}

struct Output {
    dir: tempfile::TempDir,
    bytes: Vec<u8>,
    success: bool,
}

impl Output {
    fn checked(self) -> Result<Vec<u8>, String> {
        if self.success {
            Ok(self.bytes)
        } else {
            Err("Antigravity failed. Check sign-in, model access and the installed version.".into())
        }
    }
}

fn command(exe: &Program, args: &[&str], seconds: u64) -> Result<Vec<u8>, String> {
    run(exe, args, Vec::new(), seconds, 65536)?.checked()
}

fn read_pipe(
    stream: impl Read + Send + 'static,
    limit: u64,
) -> thread::JoinHandle<std::io::Result<Vec<u8>>> {
    thread::spawn(move || {
        let mut bytes = vec![];
        stream
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    })
}

fn run(
    exe: &Program,
    args: &[impl AsRef<std::ffi::OsStr>],
    input: Vec<u8>,
    seconds: u64,
    limit: u64,
) -> Result<Output, String> {
    let dir = tempfile::tempdir().map_err(|_| "Cannot prepare the scan workspace.")?;
    // agy may print --help on stderr. Never mix diagnostics into model
    // listings or the response protocol.
    let help = args.last().is_some_and(|arg| arg.as_ref() == "--help");
    let mut command = Command::new(&exe.exe);
    command
        .args(args)
        .current_dir(dir.path())
        .env("OWLR_SCAN", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if help { Stdio::piped() } else { Stdio::null() });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start Antigravity.")?;
    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    // Drain both sides concurrently. Deadlines also cover a descendant
    // retaining a pipe after the main process exits.
    let writer = thread::spawn(move || stdin.write_all(&input));
    let mut readers = vec![read_pipe(stdout, limit)];
    if let Some(stderr) = child.stderr.take() {
        readers.push(read_pipe(stderr, limit));
    }
    let start = Instant::now();
    let mut output = Vec::new();
    loop {
        while let Some(i) = readers.iter().position(thread::JoinHandle::is_finished) {
            let bytes = readers.swap_remove(i).join().ok().and_then(Result::ok);
            let Some(bytes) = bytes.filter(|v| (v.len() + output.len()) as u64 <= limit) else {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Antigravity output is missing or exceeds the scan limit.".into());
            };
            if help && !output.is_empty() {
                output.push(b'\n');
            }
            output.extend(bytes);
        }
        match child.try_wait() {
            Ok(Some(status)) if readers.is_empty() && writer.is_finished() => {
                let sent = matches!(writer.join(), Ok(Ok(())));
                return Ok(Output {
                    dir,
                    bytes: output,
                    success: status.success() && sent,
                });
            }
            Ok(_) if start.elapsed() < Duration::from_secs(seconds) => {
                thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Antigravity timed out or stopped responding.".into());
            }
        }
    }
}

// Never echo diagnostics, tool events, conversation IDs or untrusted output.
fn answer(bytes: &[u8], structured: bool) -> Result<Reply, String> {
    let invalid = "Antigravity did not return one successful scan answer.";
    let mut result = None;
    for line in bytes
        .split(|&b| b == b'\n')
        .filter(|l| !l.trim_ascii().is_empty())
    {
        let mut frame: Value = serde_json::from_slice(line).map_err(|_| invalid)?;
        match frame["event"].as_str() {
            Some("result") if result.is_none() => result = Some(frame["result"].take()),
            Some("result" | "error") | None => return Err(invalid.into()),
            _ => {}
        }
    }
    let result = result.ok_or(invalid)?;
    if result["status"] != "SUCCESS"
        || !result["finished_reason"].is_null()
        || !result["error"].is_null() && result["error"] != ""
    {
        return Err(invalid.into());
    }
    if !result["denied_actions"].is_null()
        && !result["denied_actions"]
            .as_array()
            .is_some_and(Vec::is_empty)
    {
        return Err("Antigravity attempted a restricted action. Scan stopped.".into());
    }
    let bytes = if structured {
        let object = result["structured_output"].as_object().ok_or(invalid)?;
        serde_json::to_vec(object).map_err(|_| invalid)?
    } else {
        result["response"]
            .as_str()
            .ok_or(invalid)?
            .as_bytes()
            .to_vec()
    };
    if bytes.len() > 65536 {
        return Err("Antigravity answer exceeds 64 KiB.".into());
    }
    // The final event already includes the usage reported by individual steps.
    Ok(Reply { bytes, tokens: result["usage"]["total_tokens"].as_u64() })
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: &str = "--input-format --output-format --settings --disable-slash-commands --model";

    #[test]
    fn restricted_session_and_optional_flags_follow_installed_help() {
        let mut args = vec![];
        assert!(configure(&mut args, "--model --settings-optional").is_err());
        assert!(!configure(&mut args, BASE).unwrap());
        assert!(args.is_empty());
        assert!(
            configure(
                &mut args,
                &format!("{BASE}\n--no-server --json-schema --print-timeout")
            )
            .unwrap()
        );
        assert_eq!(
            &args[..4],
            ["--no-server", "--print-timeout", "120s", "--json-schema"]
        );
        let schema: Value = serde_json::from_str(&args[4]).unwrap();
        assert_eq!(
            schema["properties"]["repositories"]["items"]["properties"]["choices"]["properties"]["httpClients"]
                ["items"]["type"],
            "integer"
        );
        let settings: Value = serde_json::from_str(SETTINGS).unwrap();
        assert_eq!(settings["agentMode"], "");
        assert_eq!(settings["toolPermission"], "strict");
        assert_eq!(
            settings["permissions"]["deny"],
            json!([
                "command(*)",
                "read_file(*)",
                "write_file(*)",
                "read_url(*)",
                "execute_url(*)",
                "download_url(*)",
                "mcp(*)"
            ])
        );
    }

    #[test]
    fn only_a_single_final_success_goes_to_the_review() {
        let ok = br#"{"event":"result","result":{"status":"SUCCESS","response":"{}"}}"#;
        let event = br#"{"event":"step_update","step_update":{"text_delta":"wrong"}}"#;
        assert_eq!(
            answer(&[&event[..], b"\n", ok].concat(), false).unwrap().bytes,
            b"{}"
        );
        assert!(answer(ok, true).is_err());
        assert!(answer(event, false).is_err());
        assert!(answer(&[&ok[..], b"\n", ok].concat(), false).is_err());
        assert!(
            answer(
                br#"{"event":"result","result":{"status":"ERROR","response":"{}"}}"#,
                false
            )
            .is_err()
        );
    }

    #[test]
    fn structured_answer_does_not_fall_back_to_free_text() {
        let mut event = json!({"event":"result","result":{"status":"SUCCESS","response":"wrong",
            "structured_output":{"inspect":[1]}, "denied_actions":[]}});
        let parse = |v: &Value| answer(v.to_string().as_bytes(), true);
        assert_eq!(parse(&event).unwrap().bytes, br#"{"inspect":[1]}"#);
        assert_eq!(parse(&event).unwrap().tokens, None);
        event["result"]["usage"] = json!({"total_tokens": 147, "thinking_tokens": 93});
        let stream = format!("{}\n{event}", json!({"event":"step_update","step_update":{"usage":{"total_tokens":147}}}));
        assert_eq!(answer(stream.as_bytes(), true).unwrap().tokens, Some(147));
        for (key, value) in [
            ("finished_reason", json!("print_timeout")),
            ("finished_reason", json!("interrupted")),
            ("denied_actions", json!([{"command":"private"}])),
            ("status", json!("RUNNING")),
            ("structured_output", json!([])),
            ("structured_output", json!({"x":"z".repeat(65536)})),
        ] {
            let mut bad = event.clone();
            bad["result"][key] = value;
            assert!(parse(&bad).is_err());
        }
        event["result"]["structured_output"] = json!({});
        assert_eq!(parse(&event).unwrap().bytes, b"{}");
    }
}
