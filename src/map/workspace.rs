//! Match only unambiguous endpoints across independent roots. A literal
//! request path alone cannot prove deployment topology. These are candidates.
use super::{
    assistance, frameworks, http,
    model::Model,
    routes,
    scan::Project,
    service_calls::{self, Contract, Purpose},
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, io::Read};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Root {
    routes: Vec<Endpoint>,
    calls: Vec<Endpoint>,
    #[serde(default)]
    pub contracts: Vec<Contract>,
    #[serde(default)]
    workspace_role: Option<Purpose>,
}
// The setup trial needs HTTP evidence only. Do not build pages, databases,
// deployment layouts, impact graphs or optional provider indexes here.
pub(super) fn inventory(project: &Project) -> Model {
    let mut model = Model::default();
    let mut endpoints = Vec::new();
    for (file, body) in project.code_files() {
        endpoints.extend(routes::scan(project, file, body));
        model.client_calls.extend(routes::client_calls(file, body));
    }
    frameworks::scan_http(project, &mut model, &mut endpoints);
    endpoints.sort_by(|a, b| a.identity().cmp(&b.identity()));
    endpoints.dedup_by(|a, b| a.identity() == b.identity());
    model.routes = endpoints;
    assistance::scan_clients(project, &mut model);
    http::scan(project, &mut model);
    routes::resolve_calls(&mut model.client_calls, &model.routes);
    http::resolve(&mut model);
    model
}

impl Root {
    pub(super) fn from_project(project: &Project) -> Self {
        let model = inventory(project);
        Self {
            routes: model
                .routes
                .into_iter()
                .filter(|r| r.http_target())
                .map(|r| Endpoint {
                    protocol: None,
                    method: r.method,
                    path: r.path,
                    file: r.file,
                })
                .collect(),
            calls: model
                .client_calls
                .into_iter()
                .chain(model.possible_calls)
                .filter(|c| c.route.is_none())
                .map(|c| Endpoint {
                    protocol: None,
                    method: c.method,
                    path: c.path,
                    file: c.file,
                })
                .collect(),
            contracts: service_calls::contracts(project).cloned().collect(),
            ..Default::default()
        }
    }
}

#[derive(Deserialize)]
struct Endpoint {
    #[serde(default)]
    protocol: Option<String>,
    method: String,
    path: String,
    file: String,
}

impl Endpoint {
    fn http(&self) -> bool {
        self.protocol
            .as_deref()
            .is_none_or(|p| p.eq_ignore_ascii_case("http"))
    }
}

#[derive(Serialize, PartialOrd, Ord, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Match {
    pub from: usize,
    pub to: usize,
    pub caller: String,
    pub handler: String,
    pub request: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub purpose: Option<Purpose>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caller_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handler_line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub basis: Option<&'static str>,
}

pub(super) fn matches(roots: Vec<Root>) -> BTreeSet<Match> {
    let mut declarations = super::http::Endpoints::new();
    let mut unmounted = super::http::Endpoints::new();
    let mut mounted_owners = std::collections::BTreeMap::<_, BTreeSet<usize>>::new();
    for (i, root) in roots.iter().enumerate() {
        // A framework route and its decorator can describe the same
        // declaration. Keep the version with a line and symbol.
        let detailed: BTreeSet<_> = root
            .contracts
            .iter()
            .filter(|c| c.inbound)
            .map(|c| (&c.file, &c.method, &c.path))
            .collect();
        for route in root.routes.iter().filter(|e| e.http()) {
            mounted_owners
                .entry((route.method.as_str(), route.path.as_str()))
                .or_default()
                .insert(i);
            if detailed.contains(&(&route.file, &route.method, &route.path)) {
                continue;
            }
            declarations.add(&route.method, &route.path, (i, &route.file, None));
        }
        for endpoint in root.contracts.iter().filter(|e| e.inbound) {
            unmounted.add(
                &endpoint.method,
                &endpoint.path,
                (i, &endpoint.file, Some(endpoint)),
            );
            declarations.add(
                &endpoint.method,
                &endpoint.path,
                (i, &endpoint.file, Some(endpoint)),
            );
        }
    }
    let mut result = BTreeSet::new();
    for (i, root) in roots.iter().enumerate() {
        let mut grouped = std::collections::BTreeMap::<_, Vec<(Match, &str)>>::new();
        let calls = root
            .calls
            .iter()
            .filter(|e| e.http())
            .map(|e| (&e.method, &e.path, &e.file, None))
            .chain(
                root.contracts
                    .iter()
                    .filter(|e| !e.inbound)
                    .map(|e| (&e.method, &e.path, &e.file, Some(e))),
            );
        for (method, path, caller, contract) in calls {
            // Only strip a wholly dynamic tenant/base segment. Never suffix
            // match arbitrary static URLs, weak one-word paths or ambiguities.
            let mut candidates = vec![path.as_str()];
            if contract.is_some()
                && let Some(short) = path.strip_prefix("/*").filter(|s| s.starts_with('/'))
                && short
                    .split('/')
                    .filter(|s| !s.is_empty() && *s != "*")
                    .count()
                    >= 2
            {
                candidates.push(short);
            }
            let mut matched = None;
            let mut ambiguous = false;
            for candidate in candidates {
                match declarations.lookup(method, candidate) {
                    Ok(None) => (),
                    Ok(Some(value)) if matched.is_none() => matched = Some(value),
                    _ => {
                        matched = None;
                        ambiguous = true;
                        break;
                    }
                }
            }
            // Some frameworks mount an entire router under a dynamic tenant
            // and one literal prefix. A lone suffix is never enough. Require
            // distinct, unique declarations and one shared symbolic authority.
            let mut family = None;
            if matched.is_none()
                && !ambiguous
                && let Some(origin) = contract.and_then(|c| c.origin.as_deref())
                && let Some(tail) = path.strip_prefix("/*/")
                && let Some((prefix, rest)) = tail.split_once('/')
                && !prefix.is_empty()
                && prefix != "*"
                && !rest.contains('*')
                // Only an unresolved router can acquire a missing prefix.
                // A fully mounted /x in the same service cannot explain
                // /tenant/base/x. Do not choose between different services.
                && let suffix = &tail[prefix.len()..]
                && let Ok(Some(value)) = unmounted.lookup(method, suffix)
                && mounted_owners.get(&(method.as_str(),suffix)).is_none_or(|owners| owners.iter().all(|i| *i == value.0))
            {
                matched = Some(value);
                family = Some((origin, prefix, rest));
            }
            if let Some((to, file, server)) = matched
                && to != i
            {
                // Describe the caller's use of the service. A handler can
                // verify credentials internally while answering a policy query.
                let observed = contract
                    .and_then(|e| e.purpose)
                    .or_else(|| server.and_then(|e| e.purpose));
                let link = Match {
                    from: i,
                    to,
                    caller: caller.clone(),
                    handler: (*file).clone(),
                    request: format!("{method} {path}"),
                    caller_line: contract.map(|e| e.line),
                    handler_line: server.map(|e| e.line),
                    purpose: observed,
                    basis: if family.is_some() {
                        Some("shared dynamic base and matching route family")
                    } else if observed.is_some() {
                        Some("function identifiers")
                    } else if contract.is_some() || server.is_some() {
                        Some("static contract")
                    } else {
                        None
                    },
                };
                if let Some((origin, prefix, rest)) = family {
                    grouped
                        .entry((origin, prefix))
                        .or_default()
                        .push((link, rest));
                } else {
                    result.insert(link);
                }
            }
        }
        for links in grouped.into_values() {
            if links.iter().all(|(m, _)| m.to == links[0].0.to)
                && links.iter().any(|(_, name)| *name != links[0].1)
            {
                result.extend(links.into_iter().map(|(m, _)| m));
            }
        }
    }
    // A previous workspace classification may no longer fit a new caller.
    // Fall back to the hint only in the absence of signals for this pair.
    let classified: BTreeSet<_> = result
        .iter()
        .filter(|m| m.purpose.is_some())
        .map(|m| (m.from, m.to))
        .collect();
    result
        .into_iter()
        .map(|mut m| {
            if !classified.contains(&(m.from, m.to))
                && let Some(hint) = roots[m.to].workspace_role
            {
                m.purpose = Some(hint);
                m.basis = Some("workspace hint");
            }
            m
        })
        .collect()
}

pub fn run() -> Result<(), String> {
    let stream = std::io::stdin().lock().take(16 * 1024 * 1024);
    let roots =
        serde_json::from_reader(stream).map_err(|e| format!("Invalid workspace input: {e}"))?;
    let result = matches(roots);
    println!(
        "{}",
        serde_json::to_string(&result).map_err(|e| e.to_string())?
    );
    Ok(())
}

#[test]
fn a_stale_hint_cannot_override_the_current_callers_policy_checks() {
    let roots = serde_json::from_value(serde_json::json!([
        {"calls":[],"routes":[],"contracts":[
            {"file":"a.py","line":2,"method":"GET","inbound":false,"symbol":"get_roles","path":"/roles","purpose":"authorization"},
            {"file":"a.py","line":8,"method":"GET","inbound":false,"symbol":"details","path":"/account"}
        ]},
        {"calls":[], "workspaceRole":"authentication", "routes":[
            {"file":"b.py","method":"GET","path":"/roles"},
            {"file":"b.py","method":"GET","path":"/account"}
        ]}
    ])).unwrap();
    let links = matches(roots);
    assert_eq!(links.len(), 2);
    assert!(
        links
            .iter()
            .any(|m| m.purpose == Some(Purpose::Authorization))
    );
    assert!(
        links
            .iter()
            .all(|m| m.purpose != Some(Purpose::Authentication))
    );
}

#[test]
fn ambiguous_or_local_paths_never_connect_repositories() {
    let endpoint = || Endpoint {
        protocol: None,
        method: "GET".into(),
        path: "/items".into(),
        file: "main.py".into(),
    };
    let client = || Root {
        calls: vec![endpoint()],
        routes: vec![],
        ..Root::default()
    };
    let service = || Root {
        calls: vec![],
        routes: vec![endpoint()],
        ..Root::default()
    };
    assert_eq!(matches(vec![client(), service()]).len(), 1);
    let mut socket = service();
    socket.routes[0].protocol = Some("ws".into());
    assert!(matches(vec![client(), socket]).is_empty());
    assert!(matches(vec![client(), service(), service()]).is_empty());
    let mut wildcard = client();
    wildcard.calls[0].path.push_str("/*");
    let mut parameter = service();
    parameter.routes[0].path.push_str("/:id");
    assert_eq!(matches(vec![wildcard, parameter]).len(), 1);
    assert!(
        matches(vec![Root {
            calls: vec![endpoint()],
            routes: vec![endpoint()],
            ..Root::default()
        }])
        .is_empty()
    );
}
