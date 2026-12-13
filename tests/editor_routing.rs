use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
};

const CLI: &str = env!("CARGO_BIN_EXE_owlr");

fn cli(home: &Path, root: &Path) -> Command {
    let mut cmd = Command::new(CLI);
    cmd.current_dir(root)
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env_remove("OWLR_PORT");
    cmd
}

struct Ide(Child, BufReader<ChildStdout>);

impl Ide {
    fn start(home: &Path, root: &Path, ide: &str) -> Self {
        let mut child = cli(home, root)
            .arg("listen")
            .env("OWLR_LISTENER_IDE", ide)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut ready = String::new();
        output.read_line(&mut ready).unwrap();
        assert_eq!(ready.trim(), r#"{"ready":true}"#);
        Self(child, output)
    }

    fn finish(mut self) -> Vec<Value> {
        drop(self.0.stdin.take());
        let mut output = String::new();
        self.1.read_to_string(&mut output).unwrap();
        assert!(self.0.wait().unwrap().success());
        output
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

fn hook(home: &Path, root: &Path, agent: &str, payload: Value) {
    let mut cmd = cli(home, root);
    cmd.args(["hook", "--agent", agent]);
    if agent == "codex" {
        cmd.arg("--editor");
    } else if agent == "gemini" {
        cmd.arg("--native");
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    serde_json::to_writer(child.stdin.take().unwrap(), &payload).unwrap();
    assert!(child.wait().unwrap().success());
}

#[test]
fn gemini_cli_emits_reads_and_successful_edits_only_in_its_workspace() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let nested = project.path().join("nested");
    fs::create_dir(&nested).unwrap();
    let (home, root) = (home.path(), nested.as_path());
    let file = root.join("edit.txt");
    fs::write(&file, "before").unwrap();
    let vs = Ide::start(home, project.path(), "vscode");
    let send = |event: &str, tool: &str, file: &str, response: Value| {
        hook(
            home,
            root,
            "gemini",
            json!({
                "hook_event_name":event, "session_id":"cli-session", "cwd":root,
                "tool_name":tool,"tool_input":{"file_path":file}, "tool_response":response
            }),
        );
    };
    send("AfterTool", "read_file", "../other.txt", json!({}));
    send("AfterTool", "read_file", "edit.txt", json!({}));
    send("BeforeTool", "replace", "edit.txt", Value::Null);
    fs::write(&file, "after").unwrap();
    send(
        "AfterTool",
        "replace",
        "edit.txt",
        json!({"llmContent":"gemini-response-sentinel"}),
    );
    send("BeforeTool", "write_file", "edit.txt", Value::Null);
    send(
        "AfterTool",
        "write_file",
        "edit.txt",
        json!({"error":{"message":"failed"}}),
    );
    let events = vs.finish();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["reason"], "read");
    assert_eq!(events[1]["kind"], "snapshotEdit");
    assert_eq!(events[1]["agent"], "gemini");
    assert_eq!(events[1]["session_id"], "cli-session");
    assert_eq!(events[1]["before"], "before");
    assert_eq!(events[1]["text"], "after");
    assert!(!events[1].to_string().contains("gemini-response-sentinel"));
}

#[test]
fn gemini_routes_relative_paths_only_to_declared_workspace_folders() {
    let home = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let first = workspace.path().join("first");
    let second = workspace.path().join("second");
    fs::create_dir(&first).unwrap();
    fs::create_dir(&second).unwrap();
    let target = second.join("code.txt");
    fs::write(&target, "example").unwrap();
    let vs = Ide::start(home.path(), &second, "vscode");
    for roots in [json!([first]), json!([first, second])] {
        hook(
            home.path(),
            &first,
            "antigravity",
            json!({
                "modelName":"gemini", "conversationId":"chat", "cwd":first, "workspacePaths":roots,
                "hookEventName":"PostToolUse",
                "toolCall":{"id":"read","name":"read_file","args":{"Path":"../second/code.txt"}}
            }),
        );
    }
    let events = vs.finish();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["path"], json!(target.canonicalize().unwrap()));
}

#[test]
fn each_source_chooses_one_live_ide_for_the_same_workspace() {
    let home = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let (home, root) = (home.path(), project.path());
    let unrelated = Ide::start(home, other.path(), "antigravity-ide");
    let vs = Ide::start(home, root, "vscode");
    let ag = Ide::start(home, root, "antigravity-ide");
    let file = root.join("code.txt");
    fs::write(&file, "old\n").unwrap();
    let read = |args: Value, error: &str| {
        hook(
            home,
            root,
            "antigravity",
            json!({
                "modelName":"gemini", "conversationId":"chat", "cwd":root, "workspacePaths":[root],
                "hookEventName":"PostToolUse", "error":error,
                "toolCall":{"id":"read","name":"read_file","args":args}
            }),
        );
    };
    let gemini = |id: &str| {
        for phase in ["PreToolUse", "PostToolUse"] {
            hook(
                home,
                root,
                "antigravity",
                json!({
                    "modelName":"gemini", "conversationId":"chat", "cwd":root, "workspacePaths":[root],
                    "hookEventName":phase, "toolCall":{"id":id,"name":"edit_file","args":{"Path":"code.txt"}}
                }),
            );
            if phase == "PreToolUse" {
                fs::write(&file, id).unwrap();
            }
        }
    };
    let codex = |id: &str| {
        hook(
            home,
            root,
            "codex",
            json!({
                "session_id":"codex-chat","turn_id":"turn","cwd":root,"hook_event_name":"PostToolUse",
                "tool_use_id":id,"tool_name":"apply_patch","tool_input":{"command":"*** Begin Patch\n*** Update File: code.txt\n@@\n-old\n+new\n*** End Patch"}
            }),
        )
    };
    read(json!({"Path":"code.txt"}), "cancelled");
    read(json!({"Path":"code.txt","StartLine":1,"EndLine":1}), "");
    gemini("both");
    codex("both");
    let events = ag.finish();
    assert_eq!(events.len(), 2);
    assert_eq!(
        events[0],
        json!({
            "version":1,"kind":"preview","reason":"read","agent":"gemini",
            "session_id":"chat","path":file.canonicalize().unwrap(),"lines":[1,1]
        })
    );
    assert_eq!(events[1]["kind"], "snapshotEdit");
    assert_eq!(events[1]["before"], "old\n");
    assert_eq!(events[1]["text"], "both");
    read(json!({"Path":"code.txt"}), "");
    gemini("only VS Code");
    let events = vs.finish();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["agent"], "codex");
    assert_eq!(events[1]["reason"], "read");
    assert_eq!(events[1]["lines"], Value::Null);
    assert_eq!(events[2]["text"], "only VS Code");
    let ag = Ide::start(home, root, "antigravity-ide");
    codex("only Antigravity IDE");
    let events = ag.finish();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["tool_use_id"], "only Antigravity IDE");
    read(json!({"Path":"code.txt"}), "");
    gemini("neither");
    assert!(unrelated.finish().is_empty());
}

#[test]
fn edits_reach_the_editor_of_each_project_a_session_touches() {
    let home = tempfile::tempdir().unwrap();
    let projects = tempfile::tempdir().unwrap();
    let (home, session, lab) = (
        home.path(),
        projects.path().join("session"),
        projects.path().join("lab"),
    );
    fs::create_dir_all(session.join("src")).unwrap();
    fs::create_dir_all(lab.join("web/new")).unwrap();
    let codex = |id: &str, patch: String| {
        hook(
            home,
            &session,
            "codex",
            json!({
                "session_id":"codex-chat","turn_id":"turn","cwd":session,"hook_event_name":"PostToolUse",
                "tool_use_id":id,"tool_name":"apply_patch","tool_input":{"command":patch}
            }),
        )
    };
    let update = |file: &Path| format!("*** Update File: {}\n@@\n-old\n+new\n", file.display());
    let lab_file = lab.join("web/page.tsx");
    let lab_ide = Ide::start(home, &lab, "vscode");
    // The session has no editor of its own: the edited project's editor still hears it.
    codex(
        "lab only",
        format!(
            "*** Begin Patch\n{}*** Add File: {}\n+new\n*** End Patch",
            update(&lab_file),
            lab.join("web/new/added.ts").display()
        ),
    );
    let session_ide = Ide::start(home, &session, "vscode");
    codex(
        "both",
        format!(
            "*** Begin Patch\n*** Update File: src/main.rs\n@@\n-old\n+new\n{}*** End Patch",
            update(&lab_file)
        ),
    );
    codex(
        "session only",
        "*** Begin Patch\n*** Update File: src/main.rs\n@@\n-old\n+new\n*** End Patch".into(),
    );
    let ids = |events: Vec<Value>| -> Vec<String> {
        events
            .iter()
            .map(|e| e["tool_use_id"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(ids(lab_ide.finish()), ["lab only", "both"]);
    assert_eq!(ids(session_ide.finish()), ["both", "session only"]);
}
