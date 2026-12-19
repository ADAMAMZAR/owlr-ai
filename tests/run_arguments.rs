use std::process::Command;

#[test]
fn invalid_run_arguments_fail_before_any_shell_starts() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let project = home.join("project");
    std::fs::create_dir(&project).unwrap();
    let cases: [(&str, &[&str], &str); 4] = [
        ("missing command", &["run"], "missing command"),
        (
            "whitespace-only command",
            &["run", "   "],
            "expected one nonempty shell command",
        ),
        (
            "unsupported agent",
            &["run", "--agent", "gemini", "echo harmless"],
            "invalid run options",
        ),
        (
            "unsupported shell",
            &["run", "--shell", "bash", "echo harmless"],
            "invalid run options",
        ),
    ];
    for (case, args, diagnostic) in cases {
        let output = Command::new(env!("CARGO_BIN_EXE_owlr"))
            .args(args)
            .current_dir(&project)
            .env("USERPROFILE", home)
            .env("HOME", home)
            .env("CODEX_HOME", home.join(".codex"))
            .env("CLAUDE_CONFIG_DIR", home.join(".claude"))
            .env("NO_COLOR", "1")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{case}: {:?}", output.status);
        assert!(
            output.stdout.is_empty(),
            "{case}: unexpected stdout {}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(
            stderr.starts_with("owlr run: ") && stderr.contains(diagnostic),
            "{case}: stderr {stderr}"
        );
    }
    assert!(
        std::fs::read_dir(home).unwrap().count() == 1,
        "the rejected runs wrote to the test home"
    );
}
