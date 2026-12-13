//! User-level hook controls. Compute the same change for inspection and under
//! the setup lock, without touching skills, MCP servers or project settings.
use super::{antigravity, config, hooks, settings_dir};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, fs, io, path::PathBuf, process::ExitCode};

#[derive(Serialize)]
struct Status {
    active: usize,
    total: usize,
    action: Option<&'static str>,
    command: String,
    revision: String,
}

fn path(agent: &str) -> io::Result<PathBuf> {
    Ok(match agent {
        "claude-code" => settings_dir("CLAUDE_CONFIG_DIR", ".claude")?.join("settings.json"),
        "gemini" => env::var_os("GEMINI_CLI_HOME")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(env::home_dir)
            .ok_or_else(|| io::Error::other("missing home directory"))?
            .join(".gemini/settings.json"),
        "antigravity" => env::home_dir()
            .ok_or_else(|| io::Error::other("missing home directory"))?
            .join(".gemini/config/hooks.json"),
        _ => {
            return Err(io::Error::other(
                "expected claude-code, gemini or antigravity",
            ));
        }
    })
}

fn flag(value: Option<&Value>, default: bool) -> io::Result<bool> {
    match value {
        None => Ok(default),
        Some(v) => v
            .as_bool()
            .ok_or_else(|| io::Error::other("invalid hook switch")),
    }
}

fn plan(agent: &str, data: &mut Value) -> io::Result<Status> {
    if !data.is_object() {
        return Err(io::Error::other("expected a settings object"));
    }
    let handler = hooks::hook_handler(agent)?;
    let command = handler["command"].as_str().unwrap().to_owned();
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(agent, &command, &data))?)
    );
    let mut status = Status {
        active: 0,
        total: 2,
        action: None,
        command,
        revision,
    };
    match agent {
        "claude-code" => {
            status.total = hooks::EVENTS.len();
            if flag(data.get("disableAllHooks"), false)? {
                data["disableAllHooks"] = json!(false);
                status.action = Some("global");
            } else {
                status.active = status.total - hooks::merge(data, agent, "^(Edit|Write)$", None)?;
            }
        }
        "gemini" => gemini(data, handler, &mut status)?,
        "antigravity" => desktop(data, &handler, &mut status)?,
        _ => unreachable!(),
    }
    if status.active < status.total && status.action.is_none() {
        status.action = Some("setup");
    }
    Ok(status)
}

fn desktop(data: &mut Value, handler: &Value, status: &mut Status) -> io::Result<()> {
    use antigravity::{OWNER, fill_hooks};
    status.active = status.total - fill_hooks(&mut data.clone(), true)?;
    if status.active == status.total {
        return Ok(());
    }
    // A provider switch controls every command in that provider. Never turn
    // on a shared provider, even if it happens to contain an Owlr command.
    for (name, provider) in data.as_object().unwrap() {
        if flag(provider.get("enabled"), true)? {
            continue;
        }
        let handlers: Vec<_> = provider
            .as_object()
            .into_iter()
            .flat_map(|p| p.values())
            .filter_map(Value::as_array)
            .flatten()
            .filter_map(|g| g["hooks"].as_array())
            .flatten()
            .collect();
        if name != OWNER && !handlers.iter().any(|h| antigravity::is_handler(h)) {
            continue;
        }
        if name != OWNER
            || handlers.iter().any(|h| *h != handler)
            || provider
                .as_object()
                .unwrap()
                .keys()
                .any(|key| !matches!(key.as_str(), "enabled" | "PreToolUse" | "PostToolUse"))
        {
            status.action = Some("review");
            return Ok(());
        }
        status.action = Some("enable");
    }
    if status.action == Some("enable") {
        data[OWNER]["enabled"] = json!(true);
    }
    fill_hooks(data, true)?;
    Ok(())
}

const GEMINI: [(&str, &str, &str); 2] = [
    (
        "BeforeTool",
        "owlr-ai-before-tool",
        "^(write_file|replace)$",
    ),
    (
        "AfterTool",
        "owlr-ai-after-tool",
        "^(read_file|write_file|replace)$",
    ),
];

fn gemini(data: &mut Value, mut handler: Value, status: &mut Status) -> io::Result<()> {
    if data.get("hooksConfig").is_some_and(|v| !v.is_object())
        || data.get("hooks").is_some_and(|v| !v.is_object())
    {
        return Err(io::Error::other("invalid Gemini hook settings"));
    }
    if !flag(data["hooksConfig"].get("enabled"), true)? {
        data["hooksConfig"]["enabled"] = json!(true);
        status.action = Some("global");
        return Ok(());
    }
    let mut disabled: Vec<String> = match data["hooksConfig"].get("disabled") {
        Some(list) => serde_json::from_value(list.clone())?,
        None => vec![],
    };
    // Gemini disables hooks by name across events. A collision with someone
    // else's command cannot safely be resolved by removing a disabled name.
    let mut enable = Vec::new();
    for (event, name, matcher) in GEMINI {
        handler["name"] = json!(name);
        let mut present = false;
        if let Some(groups) = data["hooks"].get(event) {
            for group in groups
                .as_array()
                .ok_or_else(|| io::Error::other("invalid Gemini event"))?
            {
                for hook in group["hooks"]
                    .as_array()
                    .ok_or_else(|| io::Error::other("invalid Gemini handlers"))?
                {
                    if hook["name"] == name || hook["command"] == handler["command"] {
                        if *hook != handler || group["matcher"] != matcher || present {
                            status.action = Some("review");
                            return Ok(());
                        }
                        present = true;
                    }
                }
            }
        }
        if disabled.iter().any(|s| s == name) {
            enable.push(name);
        } else if present {
            status.active += 1;
        }
        if !present {
            if data["hooks"].get(event).is_none() {
                data["hooks"][event] = json!([]);
            }
            data["hooks"][event]
                .as_array_mut()
                .unwrap()
                .push(json!({"matcher":matcher, "hooks":[handler]}));
        }
    }
    if !enable.is_empty() {
        for name in &enable {
            let count = data["hooks"]
                .as_object()
                .unwrap()
                .values()
                .filter_map(Value::as_array)
                .flatten()
                .filter_map(|g| g["hooks"].as_array())
                .flatten()
                .filter(|h| h["name"].as_str().or(h["command"].as_str()) == Some(*name))
                .count();
            if count != 1 {
                status.action = Some("review");
                return Ok(());
            }
        }
        disabled.retain(|name| !enable.contains(&name.as_str()));
        data["hooksConfig"]["disabled"] = json!(disabled);
        status.action = Some("enable");
    }
    Ok(())
}

fn execute(agent: &str, revision: Option<&str>) -> io::Result<Status> {
    let path = path(agent)?;
    if let Some(expected) = revision {
        fs::create_dir_all(path.parent().unwrap())?;
        config::update(&path, |data| {
            let status = plan(agent, data)?;
            if status.revision != expected
                || !matches!(status.action, Some("enable" | "global" | "setup"))
            {
                return Err(io::Error::other(
                    "hook settings changed or require manual review",
                ));
            }
            Ok(true)
        })?;
    }
    plan(agent, &mut config::read(&path)?)
}

pub fn run(agent: &str, revision: Option<&str>) -> ExitCode {
    match execute(agent, revision) {
        Ok(status) => {
            println!("{}", serde_json::to_string(&status).unwrap());
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("owlr hooks: {error}");
            ExitCode::FAILURE
        }
    }
}
