use std::process::Command;

#[test]
fn cli_reports_its_compiled_build_without_changing_plain_version_output() {
    let run = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_owlr"))
            .args(args)
            .env("OWLR_BUILD", "runtime override")
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    };
    let version = env!("CARGO_PKG_VERSION");
    assert_eq!(run(&["--version"]).trim(), format!("owlr {version}"));
    let json = run(&["--version", "--json"]);
    assert_eq!(json.lines().count(), 1);
    let info: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(info["version"], version);
    let default = if cfg!(debug_assertions) {
        "test"
    } else {
        "source"
    };
    assert_eq!(info["build"], option_env!("OWLR_BUILD").unwrap_or(default));
}
