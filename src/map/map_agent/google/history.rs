//! Only the protocol of a fresh, single-turn agy process can authorize removal.
//! Never look up the latest conversation or take an ID from the model's answer.
use super::{Program, command};
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub(super) fn supported(exe: &Program) -> bool {
    command(exe, &["conversations", "clean", "--help"], 5).is_ok_and(|bytes| {
        let help = String::from_utf8_lossy(&bytes);
        help.lines()
            .any(|line| line.contains("conversations clean") && line.contains("[id...]"))
            && help.split_whitespace().any(|word| word == "--yes")
    })
}

pub(super) fn remove(exe: &Program, stream: &[u8], dir: &Path) -> bool {
    let Some(id) = scan_id(stream, dir) else {
        return false;
    };
    // Always one complete ID. Without a positional argument this command
    // could select unrelated conversations.
    command(exe, &["conversations", "clean", "--yes", &id], 8).is_ok()
}

// Deserialize only protocol metadata. Typed fields also reject duplicate
// identity keys instead of silently choosing the last value.
#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum Event {
    Init {
        conversation_id: String,
        init: Option<Start>,
    },
    StepUpdate {
        conversation_id: Option<String>,
        step_update: Step,
    },
    Result {
        conversation_id: Option<String>,
        result: End,
    },
}

#[derive(Deserialize)]
struct Start {
    cwd: Option<PathBuf>,
    conversation_id: Option<String>,
}

#[derive(Deserialize)]
struct Step {
    conversation_id: Option<String>,
    step_type: Option<String>,
    step_index: Option<u64>,
}

#[derive(Deserialize)]
struct End {
    conversation_id: String,
    status: String,
    num_turns: Option<u64>,
}

fn full_id(id: &str) -> bool {
    id.len() == 36
        && id != "00000000-0000-0000-0000-000000000000"
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn scan_id(stream: &[u8], dir: &Path) -> Option<String> {
    let mut frames = stream
        .split(|&b| b == b'\n')
        .filter(|line| !line.trim_ascii().is_empty())
        .map(serde_json::from_slice::<Event>);
    let Event::Init {
        conversation_id: id,
        init,
    } = frames.next()?.ok()?
    else {
        return None;
    };
    let agrees = |other: &Option<String>| other.as_ref().is_none_or(|value| value == &id);
    if !full_id(&id) {
        return None;
    }
    if let Some(start) = init {
        if !agrees(&start.conversation_id) {
            return None;
        }
        if let Some(cwd) = start.cwd
            && cwd != dir
            && !dir.canonicalize().is_ok_and(|path| path == cwd)
        {
            return None;
        }
    }
    while let Some(frame) = frames.next() {
        match frame.ok()? {
            Event::StepUpdate {
                conversation_id,
                step_update: step,
            } if agrees(&conversation_id)
                && agrees(&step.conversation_id)
                && !(step.step_type.as_deref() == Some("user_input")
                    && step.step_index.is_some_and(|index| index != 0)) => {}
            Event::Result {
                conversation_id,
                result,
            } if agrees(&conversation_id)
                && result.conversation_id == id
                && matches!(
                    result.status.as_str(),
                    "SUCCESS" | "ERROR" | "CANCELED" | "INTERRUPTED" | "INVALID"
                )
                && result.num_turns.is_none_or(|n| n <= 1)
                && frames.next().is_none() =>
            {
                return Some(id);
            }
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const ID: &str = "62af9e6d-2114-43c0-9fef-56f14b734053";
    const OTHER: &str = "dc602248-f63b-4311-b7ad-96e79e6d03cf";

    fn turn() -> [Value; 3] {
        [
            json!({"event":"init","conversation_id":ID,"init":{"cwd":"fresh"}}),
            json!({"event":"step_update","step_update":{"conversation_id":ID,
                "step_type":"user_input","step_index":0}}),
            json!({"event":"result","result":{"conversation_id":ID,"num_turns":1,
                "status":"SUCCESS","response":OTHER,"structured_output":{"conversation_id":OTHER}}}),
        ]
    }

    fn selected(turn: &[Value]) -> Option<String> {
        let bytes = turn
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\r\n");
        scan_id(bytes.as_bytes(), Path::new("fresh"))
    }

    #[test]
    fn only_a_matching_protocol_id_authorizes_cleanup_even_when_the_turn_failed() {
        for status in ["SUCCESS", "ERROR", "CANCELED", "INTERRUPTED"] {
            let mut events = turn();
            events[2]["result"]["status"] = json!(status);
            assert_eq!(selected(&events).as_deref(), Some(ID));
        }
        let mut events = turn();
        events[2]["result"]
            .as_object_mut()
            .unwrap()
            .remove("conversation_id");
        assert_eq!(selected(&events), None);
        events[2]["result"]["conversation_id"] = json!(OTHER);
        assert_eq!(selected(&events), None);
    }

    #[test]
    fn incomplete_ambiguous_mixed_or_resumed_streams_never_select_a_conversation() {
        let [start, step, end] = turn();
        for events in [
            vec![end.clone()],
            vec![start.clone(), step.clone()],
            vec![start.clone(), start.clone(), end.clone()],
            vec![start.clone(), end.clone(), end.clone()],
            vec![start.clone(), end.clone(), step],
            vec![start.clone(), json!({"event":"unknown"}), end.clone()],
        ] {
            assert_eq!(selected(&events), None);
        }
        for (index, pointer, value) in [
            (0, "/init/cwd", json!("elsewhere")),
            (1, "/step_update/conversation_id", json!(OTHER)),
            (1, "/step_update/step_index", json!(5)),
            (2, "/result/num_turns", json!(2)),
            (2, "/result/status", json!("RUNNING")),
        ] {
            let mut events = turn();
            *events[index].pointer_mut(pointer).unwrap() = value;
            assert_eq!(selected(&events), None);
        }
        let duplicate =
            format!(r#"{{"event":"init","conversation_id":"{OTHER}","conversation_id":"{ID}"}}"#);
        for first in [duplicate, "{".into()] {
            let stream = format!("{first}\n{end}");
            assert!(scan_id(stream.as_bytes(), Path::new("fresh")).is_none());
        }
    }

    #[test]
    fn malformed_ids_and_cli_options_never_reach_clean() {
        for bad in [
            "",
            "--yes",
            "--older-than",
            "62af9e6d",
            "00000000-0000-0000-0000-000000000000",
            "62af9e6d-2114-43c0-9fef-56f14b73405/",
            "62af9e6d-2114-43c0-9fef-56f14b734053\n",
        ] {
            let mut events = turn();
            events[0]["conversation_id"] = json!(bad);
            events[2]["result"]["conversation_id"] = json!(bad);
            assert!(selected(&[events[0].clone(), events[2].clone()]).is_none());
        }
    }
}
