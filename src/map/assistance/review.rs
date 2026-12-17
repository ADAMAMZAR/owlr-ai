//! One explicit setup runs a bounded sequence of stateless agent turns.
//! Only Rust evaluates tools and scans the in-memory draft. No intermediate
//! output (including the tool transcript) is written to the project.
use super::{CHANGED, Hints, INVALID, LIMIT, Plan, config, context::Tool, original};
use crate::map::{python, registrations, scan::Project, workspace};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub(super) const NOTICE: &str = "This analysis can use substantial tokens and incur charges. Up to three requests may send metadata, filtered documentation excerpts, dependency names and code structure to the selected provider.";
pub(super) const MAX_ROUNDS: usize = 3;
pub(super) const GUIDE: &str = include_str!("../../../skills/project-map/REVIEW.md");
const BATCH: usize = 8;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    tool: usize,
    kind: registrations::Kind,
    slots: BTreeMap<String, usize>,
}

#[derive(Default)]
pub(super) struct Review {
    choices: Value,
    shown: Value,
    offered: BTreeSet<usize>,
    inspected: BTreeSet<usize>,
    proposed: BTreeSet<registrations::Hint>,
}

impl Review {
    fn accept(
        &mut self,
        plan: &Plan,
        bytes: &[u8],
        round: usize,
    ) -> Result<(Hints, Vec<usize>), String> {
        if bytes.len() > 65536 {
            return Err(INVALID.into());
        }
        let mut reply: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
        let obj = reply.as_object_mut().ok_or(INVALID)?;
        let inspect: Vec<usize> = take(obj, "inspect")?;
        let proposals: Vec<Proposal> = take(obj, "proposals")?;
        if inspect.len() > BATCH
            || (round == MAX_ROUNDS && !inspect.is_empty())
            || inspect.iter().collect::<BTreeSet<_>>().len() != inspect.len()
            || inspect.iter().any(|id| {
                *id >= plan.choices.tools.len()
                    || self.inspected.contains(id)
                    || (round > 1 && !self.offered.contains(id))
            })
        {
            return Err(INVALID.into());
        }
        for proposal in proposals {
            let probe = plan
                .choices
                .tools
                .get(proposal.tool)
                .and_then(|t| t.probe.as_ref())
                .ok_or(INVALID)?;
            if !self.inspected.contains(&proposal.tool)
                || !probe.matches(proposal.kind, &proposal.slots)
                || !self.proposed.insert(probe.hint.clone())
            {
                return Err(
                    "The proposed convention does not match the reviewed local definition.".into(),
                );
            }
        }
        if round == 1 {
            self.choices = reply;
        } else {
            revise(&mut self.choices, reply, &self.shown)?;
        }
        let mut hints = plan.validate(&serde_json::to_vec(&self.choices).map_err(|_| INVALID)?)?;
        hints.registrations.extend(self.proposed.iter().cloned());
        if hints.registrations.len() > registrations::LIMIT {
            return Err(INVALID.into());
        }
        Ok((hints, inspect))
    }
}

fn take<T: serde::de::DeserializeOwned>(
    obj: &mut serde_json::Map<String, Value>,
    key: &str,
) -> Result<Vec<T>, String> {
    match obj.remove(key) {
        Some(value) => serde_json::from_value(value).map_err(|_| INVALID.into()),
        None => Ok(vec![]),
    }
}

// A refinement only needs to return additions or a changed classification.
// Keep the original indexes and validate the merged answer on every turn.
fn revise(saved: &mut Value, changes: Value, shown: &Value) -> Result<(), String> {
    for (key, value) in changes.as_object().ok_or(INVALID)? {
        match key.as_str() {
            "profile" if shown.get("root").is_some() => saved[key] = value.clone(),
            "architecture" => saved[key] = value.clone(),
            "api" => {
                let updates = value.as_object().ok_or(INVALID)?;
                if saved["api"].is_null() {
                    saved["api"] = json!({});
                }
                for (field, items) in updates {
                    if !matches!(field.as_str(), "roots" | "guards" | "domains") {
                        return Err(INVALID.into());
                    }
                    merge(
                        &mut saved["api"][field],
                        items,
                        field == "domains",
                        &shown["api"][field],
                    )?;
                }
            }
            "components" | "responsibilities" | "httpClients" | "httpWrappers"
            | "registrations" => {
                merge(
                    &mut saved[key],
                    value,
                    matches!(key.as_str(), "components" | "responsibilities"),
                    &shown[key],
                )?;
            }
            // A later verdict on a directory's stack extends the earlier one.
            "stacks" => {
                if saved[key].is_null() {
                    saved[key] = json!([]);
                }
                let list = saved[key].as_array_mut().ok_or(INVALID)?;
                let id = |v: &Value| v.get("id").filter(|id| !id.is_null()).cloned();
                for item in value.as_array().ok_or(INVALID)? {
                    let fields = item.as_object().ok_or(INVALID)?;
                    match list.iter_mut().find(|old| id(old) == id(item)) {
                        Some(prev) => prev.as_object_mut().ok_or(INVALID)?.extend(fields.clone()),
                        None => list.push(item.clone()),
                    }
                }
            }
            // A container has a component or a role. The last answer replaces
            // the previous one instead of adding the other field to it.
            "containers" => {
                if let (Some(list), Some(items)) = (saved[key].as_array_mut(), value.as_array()) {
                    list.retain(|old| !items.iter().any(|item| item["id"] == old["id"]));
                }
                merge(&mut saved[key], value, true, &shown[key])?;
            }
            _ => return Err(INVALID.into()),
        }
    }
    Ok(())
}

fn merge(saved: &mut Value, changes: &Value, by_id: bool, shown: &Value) -> Result<(), String> {
    if saved.is_null() {
        *saved = json!([]);
    }
    let list = saved.as_array_mut().ok_or(INVALID)?;
    let mut ids = BTreeSet::new();
    for item in changes.as_array().ok_or(INVALID)? {
        let id = (if by_id { &item["id"] } else { item })
            .as_u64()
            .ok_or(INVALID)?;
        let visible = if shown.is_array() {
            shown.get(usize::try_from(id).map_err(|_| INVALID)?)
        } else {
            shown.get(id.to_string())
        };
        if visible.is_none() || !ids.insert(id) {
            return Err(INVALID.into());
        }
        if by_id && let Some(prev) = list.iter_mut().find(|old| old["id"] == id) {
            prev.as_object_mut()
                .ok_or(INVALID)?
                .extend(item.as_object().ok_or(INVALID)?.clone());
        } else if !list.contains(item) {
            list.push(item.clone());
        }
    }
    Ok(())
}

// Reuse the decoded inputs. No optional index, provider, snapshot or graph
// export is consulted in a setup trial. Only local issues guide the next turn.
#[derive(Default)]
struct Gaps {
    mounts: BTreeSet<String>,
    clients: BTreeSet<String>,
    dynamic: BTreeSet<String>,
}

fn trial(project: &mut Project, bytes: &[u8], check_routes: bool) -> Result<Gaps, String> {
    project.config = config::Config::preview(bytes, &project.roles).ok_or(INVALID)?;
    registrations::refresh(project, &mut python::parser(), None);
    if !check_routes {
        return Ok(Gaps::default());
    }
    let model = workspace::inventory(project);
    let mut gaps = Gaps::default();
    for route in model.routes {
        if route.source == "fastapi-router" && !route.mount_hint {
            gaps.mounts.insert(route.file);
        }
    }
    for call in model.client_calls.into_iter().chain(model.possible_calls) {
        if call.route.is_none() {
            gaps.clients.insert(call.file);
        }
    }
    for (file, unit) in &project.python {
        if unit.review.unresolved != 0 {
            gaps.dynamic.insert(file.clone());
        }
    }
    Ok(gaps)
}

impl Gaps {
    fn reason(&self, tool: &Tool) -> Option<&'static str> {
        let file = tool.payload["file"].as_str()?;
        match tool.name {
            "inspectBinding" => Some("unclassified delegation"),
            "traceRoutes" if self.mounts.contains(file) => Some("unresolved mount"),
            "traceRoutes" if self.dynamic.contains(file) => Some("dynamic registration"),
            "clientCalls" if self.clients.contains(file) => Some("unmatched client"),
            _ => None,
        }
    }
}

fn next_inventory(
    plan: &Plan,
    state: &mut Review,
    ids: &[usize],
    gaps: &Gaps,
    round: usize,
) -> Result<Value, String> {
    let mut results = Vec::new();
    let mut scopes = BTreeSet::new();
    let mut files = BTreeSet::new();
    for id in ids {
        let tool = &plan.choices.tools[*id];
        scopes.insert(tool.scope.as_str());
        files.insert(tool.payload["file"].as_str().ok_or(INVALID)?);
        if let Some(probe) = &tool.probe {
            files.insert(probe.caller.as_str());
        }
        files.extend(
            tool.payload["evidence"]["imports"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
        results.push(json!({"id":id,"result":tool.payload,"question":gaps.reason(tool)}));
    }
    let inventory = serde_json::to_value(&plan.choices).map_err(|_| INVALID)?;
    let mut choices = json!({});
    let mut draft = json!({});
    if let Some(style) = state.choices.get("architecture") {
        draft["architecture"] = style.clone();
    }
    if let Some(root) = inventory.get("root") {
        choices["root"] = root.clone();
        if let Some(profile) = state.choices.get("profile") {
            draft["profile"] = profile.clone();
        }
    }
    // Stack verdicts reference components shown below or root. The closed
    // vocabulary stays visible so a correction never needs the first prompt.
    choices["vocabulary"] = inventory["vocabulary"].clone();
    if let Some(stacks) = state.choices.get("stacks") {
        draft["stacks"] = stacks.clone();
    }
    let mut remaining = 14 * 1024;
    for key in [
        "components",
        "registrations",
        "httpWrappers",
        "httpClients",
        "responsibilities",
    ] {
        let selected: BTreeMap<_, _> = state.choices[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.get("id").unwrap_or(v).as_u64().map(|id| (id, v)))
            .collect();
        for (i, item) in inventory[key].as_array().into_iter().flatten().enumerate() {
            let object = if key == "httpWrappers" {
                &item[0]
            } else {
                item
            };
            let Some(path) = object["path"].as_str().or_else(|| object["file"].as_str()) else {
                continue;
            };
            if !(key == "components" && scopes.contains(""))
                && !files.contains(path)
                && !scopes.contains(path)
                && !files
                    .iter()
                    .any(|file| file.strip_prefix(path).is_some_and(|s| s.starts_with('/')))
                && !scopes.iter().any(|scope| {
                    !scope.is_empty()
                        && path.strip_prefix(scope).is_some_and(|s| s.starts_with('/'))
                })
            {
                continue;
            }
            let previous = selected.get(&(i as u64));
            let size = item.to_string().len() + previous.map_or(0, |v| v.to_string().len()) + 24;
            if size > remaining {
                continue;
            }
            remaining -= size;
            choices[key][i.to_string()] = item.clone();
            if let Some(v) = previous {
                draft[key][i.to_string()] = (*v).clone();
            }
        }
    }
    // Documentation and dependencies often explain a service that its name
    // does not. Show every container again, with the component it can run.
    let mut budget = 4096;
    for (i, item) in inventory["containers"].as_array().into_iter().flatten().enumerate() {
        let previous = state.choices["containers"].as_array().into_iter().flatten().find(|v| v["id"] == i);
        let size = item.to_string().len() + previous.map_or(0, |v| v.to_string().len()) + 24;
        if size > budget {
            break;
        }
        budget -= size;
        choices["containers"][i.to_string()] = item.clone();
        if let Some(previous) = previous {
            draft["containers"][i.to_string()] = previous.clone();
        }
    }
    if choices.get("containers").is_some() {
        for (i, dir) in plan.choices.components.iter().enumerate() {
            let size = dir.path.len() + 12;
            if size > budget {
                break;
            }
            budget -= size;
            choices["componentPaths"][i.to_string()] = json!(dir.path);
        }
    }
    if ids.iter().any(|&i| {
        matches!(
            plan.choices.tools[i].name,
            "traceRoutes" | "traceImports" | "inspectCalls" | "inspectBinding"
        )
    }) && let Some(api) = inventory.get("api")
    {
        // Keep whole index spaces. A very large router list cannot crowd
        // out a short list of import roots or candidate access checks.
        let mut budget = 9216;
        for field in ["roots", "guards", "domains"] {
            let size = api[field].to_string().len() + state.choices["api"][field].to_string().len();
            if size > budget {
                continue;
            }
            budget -= size;
            choices["api"][field] = api[field].clone();
            if let Some(previous) = state.choices["api"].get(field) {
                draft["api"][field] = previous.clone();
            }
        }
    }
    state.shown = choices;
    let mut follow = json!({"round":round,"results":results,"choices":state.shown,"draft":draft});
    state.offered.clear();
    if round < MAX_ROUNDS {
        let mut available = LIMIT.saturating_sub(GUIDE.len() + follow.to_string().len() + 32);
        for (i, tool) in plan.choices.tools.iter().enumerate() {
            if state.inspected.contains(&i) {
                continue;
            }
            let descriptor = json!(tool);
            let size = descriptor.to_string().len() + 8;
            if size > available {
                continue;
            }
            available -= size;
            state.offered.insert(i);
            follow["tools"][i.to_string()] = descriptor;
        }
    }
    if GUIDE.trim().len() + 3 + follow.to_string().len() > LIMIT {
        return Err("The reviewed follow-up exceeded its context budget.".into());
    }
    Ok(follow)
}

/// Reviews the current page of `plan`, page `page` of `pages`.
pub(super) fn run(
    root: &Path,
    plan: &mut Plan,
    page: usize,
    pages: usize,
    ask: &mut impl FnMut(&str) -> Result<Vec<u8>, String>,
) -> Result<Hints, String> {
    let mut state = Review::default();
    let mut prompt = std::mem::take(&mut plan.prompt);
    let total = MAX_ROUNDS * pages;
    for round in 1..=MAX_ROUNDS {
        if original(root)? != plan.original {
            return Err(CHANGED.into());
        }
        let step_number = (page - 1) * MAX_ROUNDS + round;
        super::progress("agent", step_number, total);
        let bytes = ask(&prompt)?;
        super::progress("review", step_number, total);
        let (hints, next) = step(plan, &mut state, &bytes, round)?;
        let Some(next) = next else { return Ok(hints) };
        prompt = format!("{}\n\n{next}\n", GUIDE.trim());
    }
    Err(INVALID.into())
}

// Single-root and joint analysis use the same local validators, evidence
// budget and trial scan. A joint turn multiplexes the pending questions.
pub(super) fn step(
    plan: &mut Plan,
    state: &mut Review,
    bytes: &[u8],
    round: usize,
) -> Result<(Hints, Option<Value>), String> {
    let (hints, mut requested) = state.accept(plan, bytes, round)?;
    let has_questions = round == 1
        && plan.choices.tools.iter().any(|t| {
            t.probe.is_some()
                || matches!(t.name, "readDocs" | "dependencies")
                || (t.name == "traceRoutes" && !plan.choices.api.empty())
        });
    if requested.is_empty() && !has_questions && state.proposed.is_empty() {
        return Ok((hints, None));
    }
    let bytes = plan.encode(&hints)?;
    let check_routes = round < MAX_ROUNDS
        && plan.choices.tools.iter().enumerate().any(|(i, t)| {
            (requested.contains(&i) || (round == 1 && !plan.choices.api.empty()))
                && matches!(t.name, "traceRoutes" | "clientCalls")
        });
    // A convention without a matching use is the agent's decision. It stays,
    // and a later refresh reports it as an anomaly.
    let gaps = trial(&mut plan.project, &bytes, check_routes)?;
    if round == MAX_ROUNDS {
        return Ok((hints, None));
    }
    // Fill remaining first-batch capacity with actionable gaps. Never retry
    // a result the agent has already seen or charge for an empty follow-up.
    if round == 1 {
        for name in ["readDocs", "dependencies"] {
            if requested.len() < BATCH
                && !requested
                    .iter()
                    .any(|&i| plan.choices.tools[i].name == name)
                && let Some(i) = plan.choices.tools.iter().position(|t| t.name == name)
                && (plan.choices.root.is_some() || !plan.choices.components.is_empty())
            {
                requested.push(i);
            }
        }
        for (id, tool) in plan.choices.tools.iter().enumerate() {
            if requested.len() >= BATCH {
                break;
            }
            let actionable = tool.probe.is_some()
                || (matches!(
                    gaps.reason(tool),
                    Some("unresolved mount" | "dynamic registration")
                ) && !plan.choices.api.empty());
            if !requested.contains(&id) && actionable {
                requested.push(id);
            }
        }
    }
    if requested.is_empty() {
        return Ok((hints, None));
    }
    state.inspected.extend(requested.iter().copied());
    Ok((
        hints,
        Some(next_inventory(plan, state, &requested, &gaps, round + 1)?),
    ))
}
