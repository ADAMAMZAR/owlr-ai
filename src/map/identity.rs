//! These presentation hints cannot mark a route protected or link two roots.
use super::{
    classify::Role,
    native,
    profiles::{self, Profile},
    responsibilities::Kind,
    scan::Project,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn access(p: &Project, file: &str) -> Option<Kind> {
    if p.roles.get(file) != Some(&Role::Source) {
        return None;
    }
    let body = p.texts.get(file)?;
    // The Python parser resolves imported scheme constructors, including
    // aliases. This is classification evidence only, even for a bearer scheme.
    let mut authentication = p
        .python
        .get(file)
        .is_some_and(|unit| unit.settings.iter().any(|(_, kind, _)| *kind == "auth"));
    let mut authorization = false;
    for (_, line) in native::lines(body, file.ends_with(".py")).take(4000) {
        let head = line.split(['"', '\'', '\x60', '#']).next().unwrap_or("");
        if !head.contains('(') || head.len() > 512 {
            continue;
        }
        // Look for concrete checks, never just a generic "auth" path.
        for (end, _) in head.match_indices('(') {
            let part = head[..end].trim_end();
            let name = part
                .rsplit(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                .next()?;
            match name {
                "authenticate"
                | "verify_password"
                | "verifyPassword"
                | "check_password"
                | "verify_id_token"
                | "verifyIdToken"
                | "verify_token"
                | "verifyToken"
                | "validate_token"
                | "validateToken"
                | "signInWithPassword"
                | "signInWithEmailAndPassword"
                | "login_user"
                | "get_current_user"
                | "getCurrentUser" => authentication = true,
                "authorize"
                | "has_permission"
                | "hasPermission"
                | "check_permission"
                | "checkPermission"
                | "require_permission"
                | "requirePermission"
                | "permission_required"
                | "requires_permission"
                | "hasRole"
                | "has_role"
                | "hasAnyRole"
                | "hasAuthority"
                | "require_role"
                | "requireRole"
                | "roles_required"
                | "RolesAllowed"
                | "PreAuthorize" => authorization = true,
                "decode" if part.ends_with("jwt.decode") => authentication = true,
                _ => {}
            }
        }
        if authentication && authorization {
            return Some(Kind::Security);
        }
    }
    if authentication {
        Some(Kind::Authentication)
    } else if authorization {
        Some(Kind::Authorization)
    } else {
        None
    }
}

#[derive(Default, Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Signals {
    pub profiles: BTreeSet<Profile>,
    pub authentication: usize,
    pub authorization: usize,
    pub mixed_checks: usize,
    pub handlers: usize,
    pub clients: usize,
}

impl Signals {
    pub fn collect(p: &Project, technologies: &BTreeMap<String, BTreeSet<String>>) -> Self {
        let mut result = Self {
            clients: p.requests.len(),
            ..Default::default()
        };
        use super::catalog::{self, Serves};
        for stack in technologies.values() {
            for tech in stack.iter().filter_map(|name| catalog::by_label(name)) {
                match tech.serves {
                    Serves::Http => {
                        result.profiles.insert(Profile::Service);
                    }
                    Serves::Pages if tech.id == "next" => {
                        result.profiles.insert(Profile::Web);
                    }
                    _ => {}
                }
            }
        }
        let mut has_sources = false;
        for (file, role) in &p.roles {
            if *role != Role::Source {
                continue;
            }
            has_sources = true;
            let Some(body) = p.texts.get(file) else {
                continue;
            };
            match access(p, file) {
                Some(Kind::Authentication) => result.authentication += 1,
                Some(Kind::Authorization) => result.authorization += 1,
                Some(Kind::Security) => result.mixed_checks += 1,
                _ => {}
            }
            if let Some(unit) = p.python.get(file) {
                result.handlers += unit.endpoints.len();
            }
            if profiles::cli_entry(file, body) {
                result.profiles.insert(Profile::Cli);
            }
            if profiles::worker_entry(file, body) {
                result.profiles.insert(Profile::Worker);
            }
        }
        if result.handlers != 0 {
            result.profiles.insert(Profile::Service);
        }
        for (owner, stack) in technologies {
            let file = |leaf: &str| {
                p.files.contains(&if owner.is_empty() {
                    leaf.to_owned()
                } else {
                    format!("{owner}/{leaf}")
                })
            };
            if stack.contains("React") && (file("index.html") || file("public/index.html")) {
                result.profiles.insert(Profile::Web);
            }
            if stack.contains("Flutter")
                && (file("android/app/src/main/AndroidManifest.xml")
                    || file("ios/Runner/Info.plist"))
            {
                result.profiles.insert(Profile::Mobile);
            }
        }
        if p.files
            .iter()
            .any(|f| f == "tauri.conf.json" || f.ends_with("/tauri.conf.json"))
        {
            result.profiles.insert(Profile::Desktop);
        }
        if !has_sources
            && (!p.infrastructure.is_empty()
                || p.roles.values().any(|r| *r == Role::Infrastructure))
        {
            result.profiles.insert(Profile::Infrastructure);
        }
        if p.files.contains("Cargo.toml")
            && p.files.contains("src/lib.rs")
            && !p.files.contains("src/main.rs")
        {
            result.profiles.insert(Profile::Library);
        }
        result
    }

    pub fn profile(&self) -> Profile {
        profiles::combined(self.profiles.iter().copied())
    }
}
