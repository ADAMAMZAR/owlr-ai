//! One reviewed request per round for the entire workspace. Rust associates
//! every choice with a local inventory and owns all cross-folder matches.
use super::{
    BTreeSet, CHANGED, Digest, Hints, INVALID, LIMIT, Options, Path, Plan, SKILL, Sha256, Value,
    context, json, map_agent, original, progress, review,
};
use crate::map::{service_calls::Purpose, workspace};
use serde::Deserialize;

const GUIDE: &str = include_str!("../../../skills/project-map/WORKSPACE.md");
const BUDGET: usize = 256 * 1024;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    repositories: Vec<Answer>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Answer {
    root: usize,
    choices: Value,
    workspace_role: Option<Purpose>,
}

struct Joint<'a> {
    roots: Vec<&'a Path>,
    plans: Vec<Plan>,
    id: String,
    contracts: Value,
    targets: BTreeSet<usize>,
    prompt: String,
}

fn request(contracts: &Value, inventories: &[Value], round: usize) -> Result<String, String> {
    let instructions = if round == 1 { SKILL } else { review::GUIDE };
    let body = json!({"round":round,"candidateContracts":contracts,"repositories":inventories});
    let prompt = format!("{instructions}\n\n{GUIDE}\n\n{body}\n");
    if prompt.len() > BUDGET {
        return Err(
            "Workspace evidence exceeds the reviewed input budget. Select fewer folders.".into(),
        );
    }
    Ok(prompt)
}

impl<'a> Joint<'a> {
    fn prepare(roots: Vec<&'a Path>, stage: &str) -> Result<Self, String> {
        if !(2..=64).contains(&roots.len()) {
            return Err("Select 2–64 distinct workspace folders.".into());
        }
        let mut seen = BTreeSet::new();
        let mut plans = Vec::new();
        let mut inputs = Vec::new();
        let budget = LIMIT.min(SKILL.len() + (BUDGET - 32 * 1024) / roots.len());
        let mut digest = Sha256::new().chain_update(GUIDE);
        for dir in &roots {
            if !seen.insert(
                dir.canonicalize()
                    .map_err(|_| "Workspace folder is unavailable")?,
            ) {
                return Err("Duplicate workspace folder".into());
            }
        }
        // Bound filesystem pressure and preserve root order even when the
        // second folder finishes first. Only local discovery runs in parallel.
        for pair in roots.chunks(2) {
            progress(stage, plans.len() + 1, roots.len());
            let batch = std::thread::scope(|scope| {
                let workers = pair
                    .iter()
                    .map(|dir| {
                        std::thread::Builder::new()
                            .spawn_scoped(scope, move || Plan::prepare_bounded(dir, budget, false))
                            .map_err(|e| e.to_string())
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                workers
                    .into_iter()
                    .map(|worker| worker.join().map_err(|_| "Workspace discovery failed")?)
                    .collect::<Result<Vec<_>, String>>()
            })?;
            for mut plan in batch {
                digest.update(plan.id.as_bytes());
                inputs.push(json!({"root":plans.len(),"inventory":plan.choices}));
                plan.prompt.clear();
                plans.push(plan);
            }
        }
        progress("contracts", 1, 1);
        let matches = workspace::matches(
            plans
                .iter()
                .map(|plan| workspace::Root::from_project(&plan.project))
                .collect(),
        );
        let mut contracts = vec![];
        let mut targets = BTreeSet::new();
        for link in matches {
            if !context::allowed(&link.caller) || !context::allowed(&link.handler) {
                continue;
            }
            let fact = |i: usize, file: &str, line: Option<usize>| {
                let contract = plans[i]
                    .project
                    .python
                    .get(file)
                    .and_then(|u| u.contracts.iter().find(|c| Some(c.line) == line))
                    .filter(|c| context::symbol(&c.symbol));
                match contract {
                    Some(c) => json!({"root":i,"file":file,"symbol":c.symbol,"purpose":c.purpose}),
                    None => json!({"root":i,"file":file}),
                }
            };
            let a = fact(link.from, &link.caller, link.caller_line);
            let b = fact(link.to, &link.handler, link.handler_line);
            let row = json!({"caller":a,"handler":b});
            if !contracts.contains(&row) {
                if contracts.len() >= 48
                    || contracts
                        .iter()
                        .map(|v: &Value| v.to_string().len())
                        .sum::<usize>()
                        + row.to_string().len()
                        > 14000
                {
                    break;
                }
                targets.insert(link.to);
                contracts.push(row);
            }
        }
        let contracts = Value::Array(contracts);
        let prompt = request(&contracts, &inputs, 1)?;
        digest.update(prompt.as_bytes());
        let id = format!("{:x}", digest.finalize());
        Ok(Self {
            roots,
            plans,
            id,
            contracts,
            targets,
            prompt,
        })
    }

    fn preview(&self) -> Value {
        let agents: Vec<_> = ["codex", "claude-code"]
            .into_iter()
            .filter(|id| {
                self.roots
                    .iter()
                    .all(|r| map_agent::executable(r, id).is_some())
            })
            .collect();
        let mut context = Vec::new();
        let mut prompt = self.prompt.clone();
        for (root, p) in self.plans.iter().enumerate() {
            let pages = std::iter::once(&p.choices).chain(p.rest.iter().map(|(c, _)| c));
            for tool in pages.flat_map(|c| &c.tools) {
                let mut payload = tool.payload.clone();
                payload["root"] = json!(root);
                context.push(payload);
            }
            // Later pages of a large repository are separate requests.
            for (_, page) in &p.rest {
                prompt.push_str("\n\n");
                prompt.push_str(page);
            }
        }
        let extra: usize = self.plans.iter().map(|p| p.rest.len()).sum();
        let count = |f: fn(&super::Candidates) -> usize| {
            self.plans.iter().flat_map(|p| std::iter::once(&p.choices).chain(p.rest.iter().map(|(c, _)| c))).map(f).sum::<usize>()
        };
        json!({"version":3,"id":self.id,"agents":agents,"prompt":prompt,"effort":true,"pages":1 + extra,
            "maxRounds":review::MAX_ROUNDS * (1 + extra),"guide":format!("{}\n\n{GUIDE}",review::GUIDE),"context":context,
            "repositories":self.roots.len(),"contracts":self.contracts.as_array().unwrap().len(),
            "directories":count(|c|c.components.len()),"clients":count(|c|c.http_clients.len()),
            "responsibilities":count(|c|c.responsibilities.len()),"wrappers":count(|c|c.http_wrappers.len()),
            "apiChoices":count(|c|c.api.len()),"registrations":count(|c|c.registrations.len()),
            "containers":count(|c|c.containers.len())})
    }

    fn apply(
        mut self,
        expected: &str,
        mut ask: impl FnMut(&str) -> Result<Vec<u8>, String>,
    ) -> Result<(), String> {
        if expected != self.id {
            return Err(CHANGED.into());
        }
        let mut reviews: Vec<_> = self
            .roots
            .iter()
            .map(|_| review::Review::default())
            .collect();
        let mut pending: BTreeSet<_> = (0..self.roots.len()).collect();
        let mut final_hints: Vec<Option<Hints>> = self.roots.iter().map(|_| None).collect();
        for round in 1..=review::MAX_ROUNDS {
            for (i, dir) in self.roots.iter().enumerate() {
                if original(dir)? != self.plans[i].original {
                    return Err(CHANGED.into());
                }
            }
            progress("agent", round, review::MAX_ROUNDS);
            let bytes = ask(&self.prompt)?;
            if bytes.len() > 65536 {
                return Err(INVALID.into());
            }
            let reply: Reply = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
            progress("review", round, review::MAX_ROUNDS);
            let mut next = Vec::new();
            for answer in reply.repositories {
                let i = answer.root;
                if !pending.remove(&i)
                    || (answer.workspace_role.is_some() && !self.targets.contains(&i))
                {
                    return Err(INVALID.into());
                }
                let plan = &mut self.plans[i];
                let (mut hints, follow) = review::step(
                    plan,
                    &mut reviews[i],
                    &serde_json::to_vec(&answer.choices).map_err(|_| INVALID)?,
                    round,
                )?;
                hints.workspace_role = answer
                    .workspace_role
                    .or_else(|| final_hints[i].as_ref().and_then(|h| h.workspace_role));
                if plan.document.get("workspaceRole").is_some() {
                    hints.workspace_role = None;
                }
                final_hints[i] = Some(hints);
                if let Some(inventory) = follow {
                    next.push(json!({"root":i,"inventory":inventory}));
                }
            }
            if !pending.is_empty() {
                return Err(INVALID.into());
            }
            if next.is_empty() {
                break;
            }
            pending = next
                .iter()
                .map(|row| row["root"].as_u64().unwrap() as usize)
                .collect();
            self.prompt = request(&self.contracts, &next, round + 1)?;
        }
        if !pending.is_empty() {
            return Err(INVALID.into());
        }
        // The joint request carries the first page of each repository.
        // Later pages are reviewed one repository at a time.
        for (i, plan) in self.plans.iter_mut().enumerate() {
            let pages = plan.pages();
            let rest = std::mem::take(&mut plan.rest);
            for (k, (choices, prompt)) in rest.into_iter().enumerate() {
                plan.choices = choices;
                plan.prompt = prompt;
                let hints = review::run(self.roots[i], plan, k + 2, pages, &mut ask)?;
                final_hints[i].as_mut().ok_or(INVALID)?.absorb(hints, &plan.choices);
            }
        }
        let roots = self.roots;
        drop(self.plans);
        let checked = Self::prepare(roots, "validate")?;
        if checked.id != expected {
            return Err(CHANGED.into());
        }
        // Validate every document before replacing the first configuration.
        let hints = final_hints
            .into_iter()
            .collect::<Option<Vec<_>>>()
            .ok_or(INVALID)?;
        for (plan, h) in checked.plans.iter().zip(&hints) {
            plan.encode(h)?;
        }
        for (i, (plan, h)) in checked.plans.into_iter().zip(hints).enumerate() {
            progress("save", i + 1, checked.roots.len());
            plan.save(checked.roots[i], h).map_err(|err| {
                format!("Saved {i} of {} configurations. {err}", checked.roots.len())
            })?;
        }
        Ok(())
    }
}

pub(super) fn run(root: &Path, options: Options<'_>) -> Result<(), String> {
    let preview = options.action == Some("--workspace-plan");
    if options.context.is_some()
        || preview
            && (options.model.is_some()
                || options.agent.is_some()
                || options.plan_id.is_some()
                || options.effort.is_some())
    {
        return Err(crate::map::USAGE.into());
    }
    let roots = std::iter::once(root)
        .chain(options.peers.iter().map(Path::new))
        .collect();
    let joint = Joint::prepare(roots, "inventory")?;
    if preview {
        println!("{}", joint.preview());
    } else {
        let (Some(expected), Some(agent), Some(model)) =
            (options.plan_id, options.agent, options.model)
        else {
            return Err("Review --workspace-plan and use its --plan-id.".into());
        };
        if expected != joint.id {
            return Err(CHANGED.into());
        }
        if joint
            .roots
            .iter()
            .any(|dir| map_agent::executable(dir, agent).is_none())
        {
            return Err("Agent unavailable in one of the selected folders.".into());
        }
        eprintln!("owlr map: {}", review::NOTICE);
        let session = map_agent::session(root, agent, model, options.effort)?;
        let count = joint.roots.len();
        joint.apply(expected, |s| session.ask(s))?;
        println!(
            "{}",
            json!({"version":1,"initialized":true,"repositories":count})
        );
    }
    Ok(())
}
