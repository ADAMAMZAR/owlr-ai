//! Evidence for a setup-only parameter mapping. The agent sees a signature
//! and named flows, never expressions, constructor arguments or route values.
use super::{
    Candidate, Hint,
    bindings::{Action, Methods, Rule},
};
use crate::map::router::Part;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::map) struct Probe {
    #[serde(skip)]
    pub hint: Hint,
    pub name: String,
    pub parameters: Vec<String>,
    pub forwards: BTreeMap<&'static str, String>,
    pub operation: &'static str,
    pub caller: String,
    pub uses: usize,
    line: usize,
}

impl Probe {
    pub(super) fn new(c: &Candidate, rule: &Rule, file: &str) -> Self {
        let mut forwards = BTreeMap::new();
        let mut parameter = |key, arg: &String| {
            if rule.params.contains(arg) {
                forwards.insert(key, arg.clone());
            }
        };
        let single = |parts: &[Part]| {
            let mut vars = parts.iter().filter_map(|part| match part {
                Part::Symbol(name) if rule.params.contains(name) => Some(name.clone()),
                _ => None,
            });
            let one = vars.next()?;
            vars.next().is_none().then_some(one)
        };
        let operation = match &rule.action {
            Action::Route {
                path,
                methods,
                handler,
                ..
            } => {
                if let Some(key) = single(path) {
                    parameter("path", &key);
                }
                if let Some(key) = handler {
                    parameter("handler", key);
                }
                match methods {
                    Methods::WebSocket => "websocket",
                    Methods::Fixed(_) => "http",
                    Methods::ListArgument(key) | Methods::SingleArgument(key) => {
                        parameter("method", key);
                        "http"
                    }
                }
            }
            Action::Mount { child, prefix, .. } => {
                parameter("child", child);
                if let Some(key) = single(prefix) {
                    parameter("prefix", &key);
                }
                "include_router"
            }
            Action::Router(prefix) => {
                if let Some(key) = single(prefix) {
                    parameter("prefix", &key);
                }
                "APIRouter"
            }
            Action::Store(driver) => driver,
            Action::Command { name, .. } => {
                parameter("name", name);
                "add_parser"
            }
            Action::Workflow(key) => {
                parameter("resource", key);
                "workflow document reference"
            }
        };
        Self {
            hint: c.hint.clone(),
            name: c.hint.name.clone(),
            parameters: rule.params.clone(),
            forwards,
            operation,
            caller: file.into(),
            uses: c.uses,
            line: rule.line,
        }
    }

    pub fn matches(&self, kind: super::Kind, slots: &BTreeMap<String, usize>) -> bool {
        self.hint.kind == kind
            && slots.len() == self.forwards.len()
            && self.forwards.iter().all(|(role, parameter)| {
                slots.get(*role).and_then(|i| self.parameters.get(*i)) == Some(parameter)
            })
    }
}
