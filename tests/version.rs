use std::process::{Command, Output};

fn owlr(args: &[&str]) -> Output {
    let output = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .args(args)
        .env("OWLR_BUILD", "runtime override")
        .output()
        .unwrap();
    assert!(output.status.success(), "{args:?}: {:?}", output.status);
    assert!(
        output.stderr.is_empty(),
        "{args:?} wrote to stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

#[test]
fn cli_reports_its_compiled_build_without_changing_plain_version_output() {
    let run = |args: &[&str]| String::from_utf8(owlr(args).stdout).unwrap();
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

#[test]
fn short_version_flag_matches_the_long_form() {
    let long = owlr(&["--version"]);
    let short = owlr(&["-V"]);
    assert_eq!(short.status.code(), long.status.code());
    assert_eq!(short.stdout, long.stdout);
    assert_eq!(
        String::from_utf8(short.stdout).unwrap().trim(),
        format!("owlr {}", env!("CARGO_PKG_VERSION"))
    );
}
