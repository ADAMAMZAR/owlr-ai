//! Only the provider's outer response reports usage. Model text is untrusted
//! input for the existing map review, never a source of scan statistics.
use serde_json::Value;

pub(super) struct Reply {
    pub bytes: Vec<u8>,
    pub tokens: Option<u64>,
}

const INVALID: &str = "The selected agent did not return a successful scan result.";

fn input_output(usage: &Value) -> Option<u64> {
    usage["input_tokens"]
        .as_u64()?
        .checked_add(usage["output_tokens"].as_u64()?)
}

fn claude_tokens(usage: &Value) -> Option<u64> {
    // Unlike Codex, Claude excludes cache writes and reads from input_tokens.
    let mut total = input_output(usage)?;
    for key in ["cache_creation_input_tokens", "cache_read_input_tokens"] {
        if !usage[key].is_null() {
            total = total.checked_add(usage[key].as_u64()?)?;
        }
    }
    Some(total)
}

fn gemini_tokens(stats: &Value) -> Option<u64> {
    let models = stats["models"].as_object()?;
    if models.is_empty() {
        return None;
    }
    models.values().try_fold(0u64, |sum, model| {
        sum.checked_add(model["tokens"]["total"].as_u64()?)
    })
}

fn codex(bytes: &[u8]) -> Result<Reply, String> {
    let mut message = None;
    let mut result = None;
    for line in bytes
        .split(|&b| b == b'\n')
        .filter(|l| !l.trim_ascii().is_empty())
    {
        let frame: Value = serde_json::from_slice(line).map_err(|_| INVALID)?;
        match frame["type"].as_str() {
            // Commentary can precede the final answer in the same turn.
            Some("item.completed") if frame["item"]["type"] == "agent_message" => {
                let text = frame["item"]["text"].as_str().ok_or(INVALID)?;
                message = Some(text.as_bytes().to_vec());
            }
            Some("turn.completed") if result.is_none() => {
                result = Some(Reply {
                    bytes: message.take().ok_or(INVALID)?,
                    tokens: input_output(&frame["usage"]),
                });
            }
            Some("turn.completed" | "turn.failed") | None => return Err(INVALID.into()),
            _ => {}
        }
    }
    result.ok_or_else(|| INVALID.into())
}

pub(super) fn parse(agent: &str, bytes: &[u8]) -> Result<Reply, String> {
    let reply = if agent == "codex" {
        codex(bytes)?
    } else {
        let result: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        let (key, tokens) = match agent {
            "claude-code"
                if result["type"] == "result"
                    && result["subtype"] == "success"
                    && result["is_error"] != true =>
            {
                ("result", claude_tokens(&result["usage"]))
            }
            "gemini" if result["error"].is_null() => ("response", gemini_tokens(&result["stats"])),
            _ => return Err(INVALID.into()),
        };
        Reply {
            bytes: result[key].as_str().ok_or(INVALID)?.as_bytes().to_vec(),
            tokens,
        }
    };
    if reply.bytes.len() > 65536 {
        return Err("Agent response exceeds the scan limit.".into());
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn codex_uses_the_final_message_and_counts_cached_and_reasoning_tokens_once() {
        let events = br#"{"type":"turn.started"}
{"type":"item.completed","item":{"type":"agent_message","text":"Checking"}}
{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}
{"type":"turn.completed","usage":{"input_tokens":120,"cached_input_tokens":30,"output_tokens":44,"reasoning_output_tokens":18}}"#;
        let reply = parse("codex", events).unwrap();
        assert_eq!(reply.tokens, Some(164));
        assert_eq!(reply.bytes, b"{}");
        assert!(parse("codex", &[&events[..], b"\n", events].concat()).is_err());
        assert!(parse("codex", br#"{"type":"turn.completed"}"#).is_err());
        assert!(parse("codex", br#"{"type":"turn.failed"}"#).is_err());
    }

    #[test]
    fn claude_counts_both_cache_categories_but_not_the_per_model_breakdown() {
        let mut result = json!({"type":"result","subtype":"success","is_error":false,"result":"{}",
            "usage":{"input_tokens":2,"output_tokens":5,"cache_creation_input_tokens":25,"cache_read_input_tokens":100},
            "modelUsage":{"example":{"inputTokens":2}}});
        let read = |r: &Value| parse("claude-code", r.to_string().as_bytes());
        let reply = read(&result).unwrap();
        assert_eq!(reply.tokens, Some(132));
        assert_eq!(reply.bytes, b"{}");
        result["usage"]["output_tokens"] = json!(-1);
        assert_eq!(read(&result).unwrap().tokens, None);
        result["is_error"] = json!(true);
        assert!(read(&result).is_err());
    }

    #[test]
    fn gemini_needs_a_complete_total_across_all_models() {
        let mut result = json!({"response":"{\"totalTokens\":9000}","stats":{"models":{
            "one":{"tokens":{"total":25,"cached":4}}, "two":{"tokens":{"total":17}}
        }}});
        let read = |r: &Value| parse("gemini", r.to_string().as_bytes());
        assert_eq!(read(&result).unwrap().tokens, Some(42));
        result["stats"]["models"]["two"] = json!({});
        assert_eq!(read(&result).unwrap().tokens, None);
        result["stats"] = Value::Null;
        assert_eq!(read(&result).unwrap().tokens, None);
        result["error"] = json!({"message":"private"});
        assert!(read(&result).is_err());
        assert!(read(&json!({"response":"x".repeat(65537)})).is_err());
    }
}
