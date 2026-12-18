use super::*;
use std::fs;

const CLIENT: &str = r#"
import httpx
def permissions(tenant):
    url = f"https://{settings().host}/{tenant}/policy/check?ignored=private"
    return httpx.post(url)
def list_roles(tenant):
    url = "https://" + settings().host + "/" + tenant + "/policy/roles"
    return httpx.get(url)
def unrelated():
    return httpx.get("https://external.invalid/roles")
"#;
const SERVER: &str = r#"
from flask import Blueprint
bp = Blueprint("routes", __name__)
@bp.route("/check", methods=["POST"])
def check_permission(): return True
@bp.route("/roles", methods=["GET"])
def list_roles(): return []
"#;

fn fixture() -> [tempfile::TempDir; 2] {
    let roots = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    fs::write(roots[0].path().join("caller.py"), CLIENT).unwrap();
    fs::write(roots[1].path().join("policy.py"), SERVER).unwrap();
    roots
}

fn prepare(roots: &[tempfile::TempDir; 2]) -> Joint<'_> {
    Joint::prepare(roots.iter().map(|r| r.path()).collect(), "inventory").unwrap()
}

fn reply() -> Value {
    json!({"repositories":[
        {"root":1, "workspaceRole":"authorization", "choices":{"components":[], "httpClients":[]}},
        {"root":0, "choices":{"components":[], "httpClients":[]}}
    ]})
}

#[test]
fn shared_context_persists_only_local_hints_and_rechecks_evidence() {
    let roots = fixture();
    let plan = prepare(&roots);
    let id = plan.id.clone();
    assert_eq!(plan.contracts.as_array().unwrap().len(), 2);
    assert!(!plan.prompt.contains("ignored=private") && !plan.prompt.contains("external.invalid"));
    assert!(!plan.prompt.contains("/policy/roles") && !plan.prompt.contains("settings().host"));
    let mut calls = 0;
    plan.apply(&id, |prompt| {
        calls += 1;
        assert!(prompt.contains("caller.py") && prompt.contains("policy.py"));
        assert!(prompt.contains("candidateContracts"));
        Ok(reply().to_string().into_bytes())
    })
    .unwrap();
    assert_eq!(calls, 1);
    let load = |i: usize| {
        let bytes = fs::read(roots[i].path().join(".owlr/project.json")).unwrap();
        serde_json::from_slice::<Value>(&bytes).unwrap()
    };
    assert!(load(0)["assisted"].get("workspaceRole").is_none());
    assert_eq!(load(1)["assisted"]["workspaceRole"], "authorization");
    assert!(!load(1).to_string().contains("caller.py"));
    let model = crate::map::build(roots[1].path()).unwrap();
    assert_eq!(model.workspace_role, Some(Purpose::Authorization));
    fs::write(
        roots[1].path().join("policy.py"),
        SERVER.replace("/roles", "/removed"),
    )
    .unwrap();
    assert!(prepare(&roots).contracts.as_array().unwrap().is_empty());
}

#[test]
fn reject_duplicate_missing_wrong_target_and_changed_peer_before_saving() {
    let roots = fixture();
    for invalid in ["missing", "duplicate", "wrong", "invented", "changed"] {
        let plan = prepare(&roots);
        let id = plan.id.clone();
        let mut answer = reply();
        let rows = answer["repositories"].as_array_mut().unwrap();
        match invalid {
            "missing" => rows.truncate(1),
            "duplicate" => rows[1]["root"] = json!(1),
            "wrong" => rows[1]["workspaceRole"] = json!("authentication"),
            "invented" => rows[0]["links"] = json!([0]),
            _ => {}
        }
        let result = plan.apply(&id, |_| {
            if invalid == "changed" {
                fs::write(roots[1].path().join("policy.py"), "").unwrap();
            }
            Ok(answer.to_string().into_bytes())
        });
        assert!(result.is_err(), "{invalid}");
        assert!(
            roots
                .iter()
                .all(|r| !r.path().join(".owlr/project.json").exists())
        );
    }
}

#[test]
fn different_authorities_ambiguous_routes_and_local_declarations_do_not_join() {
    let roots = fixture();
    fs::write(
        roots[0].path().join("caller.py"),
        CLIENT.replacen("settings()", "other()", 1),
    )
    .unwrap();
    assert_eq!(prepare(&roots).contracts, json!([]));
    fs::write(roots[0].path().join("caller.py"), CLIENT).unwrap();
    fs::write(roots[0].path().join("local.py"), SERVER).unwrap();
    assert_eq!(prepare(&roots).contracts, json!([]));
    let duplicated = Joint::prepare(vec![roots[0].path(), roots[0].path()], "inventory");
    assert!(duplicated.is_err());
}

#[test]
fn shared_review_includes_literal_clients_and_excludes_external_hosts_and_queries() {
    let roots = fixture();
    fs::write(
        roots[0].path().join("caller.py"),
        r#"
import requests
def prices():
    return requests.get('/prices')
def elsewhere(tenant):
    return requests.get(f'https://{tenant}.external.invalid/check')
"#,
    )
    .unwrap();
    fs::write(
        roots[1].path().join("policy.py"),
        r#"
from fastapi import FastAPI
app = FastAPI()
@app.get('/prices')
def price(): pass
@app.get('/check')
def extra(): pass
"#,
    )
    .unwrap();
    let plan = prepare(&roots);
    assert_eq!(plan.contracts.as_array().unwrap().len(), 1);
    assert_eq!(plan.contracts[0]["caller"]["file"], "caller.py");
    assert_eq!(plan.contracts[0]["handler"]["root"], 1);
    assert!(!plan.prompt.contains("/prices"));
    assert!(
        plan.plans[0].project.python["caller.py"]
            .contracts
            .is_empty()
    );
}

#[test]
fn a_joint_follow_up_contains_the_requested_evidence_and_preserves_a_finished_peer() {
    let roots = fixture();
    fs::write(
        roots[0].path().join("README.md"),
        "A web app for staff to review access rights.",
    )
    .unwrap();
    let plan = prepare(&roots);
    let id = plan.id.clone();
    let tool = plan.plans[0]
        .choices
        .tools
        .iter()
        .position(|t| t.name == "readDocs")
        .unwrap();
    let mut calls = 0;
    plan.apply(&id, |prompt| {
        calls += 1;
        let body: Value = serde_json::from_str(prompt.trim().lines().last().unwrap()).unwrap();
        assert_eq!(body["round"], calls);
        assert_eq!(body["candidateContracts"].as_array().unwrap().len(), 2);
        if calls == 1 {
            let mut answer = reply();
            answer["repositories"][1]["choices"]["inspect"] = json!([tool]);
            Ok(answer.to_string().into_bytes())
        } else {
            assert!(prompt.contains("review access rights"));
            assert_eq!(body["repositories"].as_array().unwrap().len(), 1);
            assert_eq!(body["repositories"][0]["root"], 0);
            Ok(json!({"repositories":[{"root":0,"choices":{}}]})
                .to_string()
                .into_bytes())
        }
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!(
        crate::map::build(roots[1].path()).unwrap().workspace_role,
        Some(Purpose::Authorization)
    );
}
