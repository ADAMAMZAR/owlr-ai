//! Workspace setup shares aggregate signals, never other roots' source,
//! paths, choices, or writable configuration. Keep one parsed project at a time.
use super::{BTreeSet, Digest, LIMIT, Path, Plan, Sha256, Value, json, map_agent, review};
use crate::map::{identity::Signals, profiles::Profile};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const RESERVE: usize = 1024;
const MAX_ROOTS: usize = 64;

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Peers {
    repositories: usize,
    profiles: BTreeMap<Profile, usize>,
    with_authentication: usize,
    with_authorization: usize,
    with_mixed_checks: usize,
    with_handlers: usize,
    with_clients: usize,
}

impl Peers {
    fn add(&mut self, signals: &Signals) {
        self.repositories += 1;
        *self.profiles.entry(signals.profile()).or_default() += 1;
        self.with_authentication += usize::from(signals.authentication > 0);
        self.with_authorization += usize::from(signals.authorization > 0);
        self.with_mixed_checks += usize::from(signals.mixed_checks > 0);
        self.with_handlers += usize::from(signals.handlers > 0);
        self.with_clients += usize::from(signals.clients > 0);
    }

    fn bind(&self, id: &str, prompt: &str) -> (String, String, String) {
        let context = serde_json::to_string(self).unwrap();
        let digest = Sha256::new()
            .chain_update(id)
            .chain_update(&context)
            .finalize();
        let (guide, inventory) = prompt.trim_end().rsplit_once('\n').unwrap();
        let prompt = format!(
            "{guide}\nOther selected repositories (counts only): {context}\n\n{inventory}\n"
        );
        (format!("{digest:x}"), prompt, context)
    }
}

pub(super) fn prepare(root: &Path, context: Option<&str>, incremental: bool) -> Result<Plan, String> {
    let Some(text) = context else {
        return Plan::prepare(root, incremental);
    };
    let invalid = "Invalid workspace context. Review the selected repositories again.";
    if text.len() > RESERVE {
        return Err(invalid.into());
    }
    let peers: Peers = serde_json::from_str(text).map_err(|_| invalid)?;
    let n = peers.repositories;
    if !(1..MAX_ROOTS).contains(&n)
        || [
            peers.with_authentication,
            peers.with_authorization,
            peers.with_mixed_checks,
            peers.with_handlers,
            peers.with_clients,
        ]
        .into_iter()
        .chain(peers.profiles.values().copied())
        .any(|v| v > n)
        || peers.profiles.values().sum::<usize>() != n
    {
        return Err(invalid.into());
    }
    let mut plan = Plan::prepare_bounded(root, LIMIT - RESERVE, incremental)?;
    (plan.id, plan.prompt, _) = peers.bind(&plan.id, &plan.prompt);
    Ok(plan)
}

fn describe(root: &Path, plan: &Plan) -> Value {
    let available = map_agent::available(&[root]);
    let pages = || std::iter::once(&plan.choices).chain(plan.rest.iter().map(|(c, _)| c));
    let count = |f: fn(&super::Candidates) -> usize| pages().map(f).sum::<usize>();
    let prompt = std::iter::once(plan.prompt.as_str()).chain(plan.rest.iter().map(|(_, p)| p.as_str())).collect::<Vec<_>>().join("\n\n");
    json!({"version":2, "id":plan.id, "agents":available.agents, "agentSources":available.sources,
        "editorAgents":map_agent::EDITORS, "antigravityDesktop":available.antigravity, "prompt":prompt, "effort":true,
        "notice":review::NOTICE, "maxRounds":review::MAX_ROUNDS * plan.pages(), "guide":review::GUIDE,
        "pages":plan.pages(), "incremental":plan.incremental,
        "context":pages().flat_map(|c| c.tools.iter().map(|t| &t.payload)).collect::<Vec<_>>(),
        "directories":count(|c| c.components.len()), "clients":count(|c| c.http_clients.len()),
        "wrappers":count(|c| c.http_wrappers.len()),"responsibilities":count(|c| c.responsibilities.len()),
        "apiChoices":count(|c| c.api.len()),"registrations":count(|c| c.registrations.len()),
        "containers":count(|c| c.containers.len()),
        "technologies":count(|c| c.root.iter().chain(&c.components).map(|d| d.technologies.len() + d.route_styles.len()).sum())})
}

pub(super) fn preview(root: &Path, peers: &[&str], incremental: bool) -> Result<Value, String> {
    if peers.is_empty() {
        return Ok(describe(root, &Plan::prepare(root, incremental)?));
    }
    if peers.len() >= MAX_ROOTS {
        return Err(format!("Select at most {MAX_ROOTS} repositories per scan."));
    }
    let mut seen = BTreeSet::new();
    let mut plans = Vec::new();
    let mut summaries = Vec::new();
    for dir in std::iter::once(root).chain(peers.iter().map(Path::new)) {
        let canonical = dir
            .canonicalize()
            .map_err(|_| "Workspace folder is unavailable")?;
        if !seen.insert(canonical) {
            return Err("Duplicate workspace folder".into());
        }
        let plan = Plan::prepare_bounded(dir, LIMIT - RESERVE, false)?;
        plans.push(describe(dir, &plan));
        summaries.push(plan.choices.signals);
    }
    for (index, plan) in plans.iter_mut().enumerate() {
        let mut others = Peers::default();
        for (i, signals) in summaries.iter().enumerate() {
            if index != i {
                others.add(signals);
            }
        }
        let (id, prompt, context) = others.bind(
            plan["id"].as_str().unwrap(),
            plan["prompt"].as_str().unwrap(),
        );
        plan["id"] = Value::String(id);
        plan["prompt"] = Value::String(prompt);
        plan["workspaceContext"] = Value::String(context);
    }
    Ok(json!({"version":1,"plans":plans}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn workspace_plan_is_private_reviewable_and_each_root_works_alone() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let (one, two) = (a.path(), b.path());
        fs::create_dir_all(one.join("server/auth")).unwrap();
        fs::write(one.join("server/pyproject.toml"), "").unwrap();
        fs::write(
            one.join("server/auth/session.py"),
            "def verify_password(p): pass\n",
        )
        .unwrap();
        fs::write(
            one.join("server/main.py"),
            "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/items')\ndef items(): pass\n",
        )
        .unwrap();
        fs::create_dir_all(two.join("policies")).unwrap();
        fs::write(
            two.join("policies/staff.py"),
            "def has_permission(user): pass\n",
        )
        .unwrap();
        let standalone = preview(one, &[], false).unwrap();
        let batch = preview(one, &[two.to_str().unwrap()], false).unwrap();
        let plan = &batch["plans"][0];
        let id = plan["id"].as_str();
        let context = plan["workspaceContext"].as_str();
        assert_ne!(id, standalone["id"].as_str());
        assert!(standalone.get("workspaceContext").is_none());
        assert!(preview(one, &[one.to_str().unwrap()], false).is_err());
        assert!(prepare(one, Some(r#"{"repositories":1,"path":"x"}"#), false).is_err());
        let other: Value = serde_json::from_str(context.unwrap()).unwrap();
        assert_eq!(other["withAuthorization"], 1);
        assert_eq!(other["withAuthentication"], 0);
        let prompt = plan["prompt"].as_str().unwrap();
        assert!(prompt.contains(context.unwrap()) && prompt.len() <= LIMIT);
        assert!(!prompt.contains("staff.py") && !prompt.contains(two.to_str().unwrap()));
        assert_eq!(prepare(one, context, false).unwrap().prompt, prompt);
        let wrong = batch["plans"][1]["workspaceContext"].as_str();
        assert!(
            super::super::assist_scoped(one, id, wrong, false, |_| panic!("context changed")).is_err()
        );
        assert!(!one.join(".owlr/project.json").exists());
        super::super::assist_scoped(one, id, context, false, |p| {
            Ok(if p == prompt {
                br#"{"components":[],"httpClients":[],"architecture":"microservices"}"#.to_vec()
            } else {
                b"{}".to_vec()
            })
        })
        .unwrap();
        assert!(!two.join(".owlr/project.json").exists());
        let config: Value =
            serde_json::from_slice(&fs::read(one.join(".owlr/project.json")).unwrap()).unwrap();
        assert_eq!(config["assisted"]["profile"], "service");
        assert_eq!(config["assisted"]["architecture"], "microservices");
        assert!(!config.to_string().contains("withAuthorization"));
        drop(b);
        let snapshot = json!(crate::map::build(one).unwrap());
        assert_eq!(snapshot["projectProfile"], "service");
        assert_eq!(snapshot["architecture"], "microservices");
        assert_eq!(
            snapshot["responsibilities"]["server/auth/session.py"]["kind"],
            "authentication"
        );
    }

    #[test]
    fn manual_labels_win_and_legacy_security_is_refined_only_with_local_evidence() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::create_dir(dir.join(".owlr")).unwrap();
        fs::create_dir(dir.join("auth")).unwrap();
        for (file, body) in [
            ("checks", "def verify_token(): pass"),
            (
                "scheme",
                "from fastapi.security import HTTPBasic as Basic\ncredentials = Basic()\n",
            ),
            ("policy", "def has_permission(): pass"),
            ("combined", "def authorize(): return verify_token()"),
            (
                "unknown",
                "# verify_password()\nmessage = 'has_permission()'",
            ),
            ("fixed", "def verify_password(): pass"),
        ] {
            fs::write(dir.join(format!("auth/{file}.py")), body).unwrap();
        }
        fs::write(dir.join(".owlr/project.json"),r#"{"version":1,"profile":"web","architecture":"monolith",
            "responsibilities":{"auth/fixed.py":"authorization"},
            "assisted":{"version":1,"components":[],"httpClients":[],"profile":"service","architecture":"microservices",
            "responsibilities":{"auth":"security"}}}"#).unwrap();
        let model = json!(crate::map::build(dir).unwrap());
        assert_eq!(model["projectProfile"], "web");
        assert_eq!(model["architecture"], "monolith");
        let assignments = &model["responsibilities"];
        assert_eq!(assignments["auth/checks.py"]["kind"], "authentication");
        assert_eq!(assignments["auth/scheme.py"]["kind"], "authentication");
        assert_eq!(assignments["auth/policy.py"]["kind"], "authorization");
        assert_eq!(assignments["auth/combined.py"]["kind"], "security");
        assert_eq!(assignments["auth/unknown.py"]["kind"], "security");
        assert_eq!(assignments["auth/fixed.py"]["source"], "manual");
    }
}
