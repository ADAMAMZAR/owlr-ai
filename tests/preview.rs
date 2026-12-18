use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader},
    process::{Command, Stdio},
};

#[test]
fn read_reports_only_returned_lines_and_edit_preview_preserves_the_file() {
    let exe = env!("CARGO_BIN_EXE_owlr");
    let home = tempfile::tempdir().unwrap();
    let root = std::env::temp_dir().join(format!("owlr-preview-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let name = "with spaces.txt";
    let original = "first\r\nsecond\r\nthird";
    fs::write(root.join(name), original).unwrap();
    let mut listener = Command::new(exe)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .arg("listen")
        .current_dir(&root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut frames = BufReader::new(listener.stdout.take().unwrap()).lines();
    assert_eq!(frames.next().unwrap().unwrap(), r#"{"ready":true}"#);

    let run = |thread: &str, args: &[&str]| {
        Command::new(exe)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("OWLR_EDITOR", "vscode")
            .args(args)
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .env("CODEX_SESSION_ID", "test-codex-session")
            .env("CODEX_THREAD_ID", thread)
            .current_dir(&root)
            .output()
            .unwrap()
    };
    assert!(run("child-a", &["watch", "vscode", "off"]).status.success());
    assert_eq!(
        run("paused", &["read", name, "2", "8"]).stdout,
        b"2:second\n3:third\n"
    );
    assert!(run("paused", &["preview", name]).status.success());
    assert!(run("child-a", &["watch", "vscode", "on"]).status.success());
    let read = run("child-a", &["read", name, "2", "8"]);
    assert!(read.status.success());
    assert_eq!(read.stdout, b"2:second\n3:third\n");
    let preview = run("child-b", &["preview", name, "1", "2"]);
    assert!(preview.status.success() && preview.stdout.is_empty());
    assert!(!run("child-a", &["read", name, "0", "1"]).status.success());
    assert!(!run("child-a", &["preview", "missing"]).status.success());
    assert!(
        run("test-codex-session", &["read", name, "9", "10"])
            .stdout
            .is_empty()
    );
    let custom = Command::new(exe)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("OWLR_EDITOR", "vscode")
        .env("OWLR_AGENT", "example-ai")
        .env("OWLR_SESSION_ID", "custom-session")
        .env("CODEX_THREAD_ID", "inherited")
        .current_dir(&root)
        .args(["preview", name])
        .output()
        .unwrap();
    assert!(custom.status.success());
    // The agent's starting folder has no listener. Both commands belong
    // to the workspace that contains the file, not to the agent's cwd.
    for command in ["read", "preview"] {
        let output = Command::new(exe)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("OWLR_EDITOR", "vscode")
            .env("CODEX_THREAD_ID", "outside")
            .current_dir(home.path())
            .arg(command)
            .arg(root.join(name))
            .args(["1", "2"])
            .output()
            .unwrap();
        assert!(output.status.success());
    }
    drop(listener.stdin.take());
    assert!(listener.wait().unwrap().success());
    let events: Vec<Value> = frames
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    assert_eq!(events.len(), 6);
    for (event, reason) in events[4..].iter().zip(["read", "beforeEdit"]) {
        assert_eq!(event["reason"], reason);
        assert_eq!(event["lines"], serde_json::json!([1, 2]));
        assert_eq!(event["path"], root.join(name).to_str().unwrap());
    }
    assert_eq!(events[3]["agent"], "example-ai");
    assert_eq!(events[3]["session_id"], "custom-session");
    assert!(events[3].get("thread_id").is_none());
    for (event, (thread, reason, range)) in events.iter().zip([
        ("child-a", "read", serde_json::json!([2, 3])),
        ("child-b", "beforeEdit", serde_json::json!([1, 2])),
        ("test-codex-session", "read", Value::Null),
    ]) {
        assert_eq!(event["kind"], "preview");
        assert_eq!(event["agent"], "codex");
        assert_eq!(event["session_id"], "test-codex-session");
        assert_eq!(event["thread_id"], thread);
        assert_eq!(event["reason"], reason);
        assert_eq!(event["lines"], range);
        assert!(event["path"].as_str().unwrap().ends_with(name));
    }
    assert_eq!(fs::read_to_string(root.join(name)).unwrap(), original);
    fs::remove_file(root.join(name)).unwrap();
    fs::remove_dir(root).unwrap();
}

#[test]
fn invalid_line_ranges_fail_without_output_events_or_file_changes() {
    let exe = env!("CARGO_BIN_EXE_owlr");
    let home = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let name = "notes.txt";
    let original = "first\nsecond\nthird\n";
    fs::write(root.path().join(name), original).unwrap();
    let mut listener = Command::new(exe)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .arg("listen")
        .current_dir(root.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut frames = BufReader::new(listener.stdout.take().unwrap()).lines();
    assert_eq!(frames.next().unwrap().unwrap(), r#"{"ready":true}"#);

    let run = |args: &[&str]| {
        Command::new(exe)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("OWLR_EDITOR", "vscode")
            .args(args)
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .env("CODEX_SESSION_ID", "test-codex-session")
            .env("CODEX_THREAD_ID", "invalid-ranges")
            .current_dir(root.path())
            .output()
            .unwrap()
    };
    assert!(run(&["watch", "vscode", "on"]).status.success());

    let invalid: [&[&str]; 8] = [
        &["3", "2"],
        &["one", "2"],
        &["2", "two"],
        &["0", "1"],
        &["-1", "2"],
        &["1"],
        &["1", "2", "3"],
        &["", ""],
    ];
    for command in ["read", "preview"] {
        for range in invalid {
            let mut args = vec![command, name];
            args.extend(range);
            let output = run(&args);
            assert!(!output.status.success(), "{args:?} succeeded");
            assert!(output.stdout.is_empty(), "{args:?} wrote to stdout");
            let stderr = String::from_utf8(output.stderr).unwrap();
            assert!(stderr.contains("expected FIRST LAST"), "{args:?}: {stderr}");
        }
    }
    assert_eq!(
        fs::read_to_string(root.path().join(name)).unwrap(),
        original
    );

    let control = run(&["preview", name, "1", "2"]);
    assert!(control.status.success());
    drop(listener.stdin.take());
    assert!(listener.wait().unwrap().success());
    let events: Vec<Value> = frames
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["reason"], "beforeEdit");
    assert_eq!(events[0]["lines"], serde_json::json!([1, 2]));
    assert_eq!(
        fs::read_to_string(root.path().join(name)).unwrap(),
        original
    );
}

#[test]
fn claude_code_reads_join_the_prompt_being_answered() {
    let exe = env!("CARGO_BIN_EXE_owlr");
    let home = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    // The CLI sees the physical working directory, including /private on macOS.
    let project = root.path().canonicalize().unwrap();
    let nested = project.join("src");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("main.rs"), "fn main() {}\n").unwrap();
    // Claude Code names a project folder after its path.
    let folder: String = project
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let projects = home.path().join("claude/projects").join(folder);
    fs::create_dir_all(&projects).unwrap();
    fs::write(
        projects.join("claude-session.jsonl"),
        [
            r#"{"type":"user","promptId":"first-prompt","message":{"content":"one"}}"#,
            r#"{"type":"user","promptId":"second-prompt","message":{"content":"two"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#,
            "",
        ]
        .join("\n"),
    )
    .unwrap();
    let mut listener = Command::new(exe)
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .arg("listen")
        .current_dir(&project)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut frames = BufReader::new(listener.stdout.take().unwrap()).lines();
    assert_eq!(frames.next().unwrap().unwrap(), r#"{"ready":true}"#);
    let run = |session: &str, args: &[&str]| {
        Command::new(exe)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("CLAUDE_CONFIG_DIR", home.path().join("claude"))
            .env("OWLR_EDITOR", "vscode")
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", session)
            .env_remove("CLAUDE_PROJECT_DIR")
            .env_remove("CODEX_THREAD_ID")
            .env_remove("CODEX_SESSION_ID")
            .env_remove("OWLR_AGENT")
            .args(args)
            // A command can run in a subfolder of the project.
            .current_dir(&nested)
            .output()
            .unwrap()
    };
    assert!(run("claude-session", &["watch", "vscode", "on"]).status.success());
    assert!(run("claude-session", &["read", "main.rs"]).status.success());
    assert!(run("claude-session", &["preview", "main.rs", "1", "1"]).status.success());
    // Without a transcript the read still arrives, with the session only.
    assert!(run("other-session", &["read", "main.rs"]).status.success());
    drop(listener.stdin.take());
    assert!(listener.wait().unwrap().success());
    let events: Vec<Value> = frames
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    assert_eq!(events.len(), 3);
    for (event, (session, turn)) in events.iter().zip([
        ("claude-session", Some("second-prompt")),
        ("claude-session", Some("second-prompt")),
        ("other-session", None),
    ]) {
        assert_eq!(event["agent"], "claude-code");
        assert_eq!(event["session_id"], session);
        assert_eq!(event.get("turn_id").and_then(Value::as_str), turn);
    }
}
