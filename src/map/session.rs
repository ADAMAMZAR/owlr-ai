//! Short-lived stdin session for the extension's automatic snapshots. Reuse
//! decoded inputs only. Recompute all graph facts so deletions, reverse edges,
//! route ambiguity and provider freshness follow the same rules as a cold scan.
use super::{
    analyze, config,
    scan::{self, Project},
};
use std::{
    io::{self, BufRead, Read, Write},
    path::Path,
    time::{Duration, Instant},
};

const MAX_REQUEST: u64 = 1 << 20;
const MAX_TEXTS: usize = 48 << 20;

struct Inputs {
    project: Project,
    configuration: Vec<u8>,
    loaded: Instant,
    batches: u8,
}

impl Inputs {
    fn refresh(&mut self, root: &Path, files: &[String]) -> bool {
        if files.is_empty()
            || files.len() > 256
            || self.batches >= 32
            || self.loaded.elapsed() >= Duration::from_secs(120)
        {
            return false;
        }
        let mut parser = super::python::parser();
        for file in files {
            // A new path, manifest, config or removed file can change ownership.
            // Re-discover the tree whenever the set of inputs could have changed.
            let Some(text) = self.project.texts.get_mut(file) else {
                return false;
            };
            if !config::inside(root, file) {
                return false;
            }
            let Ok(Some(current)) = scan::read_text(root, file) else {
                return false;
            };
            if file.ends_with(".py") {
                let python = &mut self.project.python;
                if let Some(unit) = super::python::parse(file, &current, &mut parser) {
                    python.insert(file.clone(), unit);
                } else {
                    python.remove(file);
                }
            }
            if let Some(requests) = super::http::parse(file, &current) {
                self.project.requests.insert(file.clone(), requests);
            } else {
                self.project.requests.remove(file);
            }
            *text = current;
        }
        super::registrations::refresh(&mut self.project, &mut parser, Some(files));
        self.batches += 1;
        true
    }

    fn bounded(&self) -> bool {
        self.project.roles.len() <= 100_000
            && self.project.texts.values().map(String::len).sum::<usize>() <= MAX_TEXTS
    }
}

pub fn run(root: &Path, output: &str) -> Result<(), String> {
    let mut input = io::stdin().lock();
    let mut state: Option<Inputs> = None;
    let mut response = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        let size = (&mut input)
            .take(MAX_REQUEST + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| e.to_string())?;
        if size == 0 {
            return Ok(());
        }
        if size as u64 > MAX_REQUEST || !line.ends_with(b"\n") {
            return Err("Invalid map request".into());
        }
        let files: Option<Vec<String>> =
            serde_json::from_slice(&line).map_err(|e| e.to_string())?;
        // A dropped filesystem event must not keep obsolete hints in a warm session.
        let configuration = super::assistance::require(root)?;
        let warm = state
            .as_mut()
            .zip(files.as_ref())
            .is_some_and(|(cache, files)| {
                cache.configuration == configuration && cache.refresh(root, files)
            });
        if !warm {
            state = Some(Inputs {
                project: Project::load(root).map_err(|e| e.to_string())?,
                configuration,
                loaded: Instant::now(),
                batches: 0,
            });
        }
        let cache = state.as_ref().unwrap();
        let model = analyze(root, &cache.project);
        let text = serde_json::to_string_pretty(&model).map_err(|e| e.to_string())?;
        super::write(Some(output), &(text + "\n"))?;
        if !cache.bounded() {
            state = None;
        }
        writeln!(response, "{}", if warm { "updated" } else { "scanned" })
            .and_then(|_| response.flush())
            .map_err(|e| e.to_string())?;
    }
}

#[test]
fn registration_changes_refresh_unedited_callers_and_match_a_cold_scan() {
    use std::fs;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let config = r#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[],
        "registrations":[{"kind":"http","file":"bindings.py","name":"attach"}]}}"#;
    fs::create_dir(root.join(".owlr")).unwrap();
    fs::write(root.join(".owlr/project.json"), config).unwrap();
    let call = "from fastapi import FastAPI\nfrom bindings import attach\napp = FastAPI()\ndef run(): pass\nattach(app, '/one', run)\n";
    let helper = "def attach(app, url, fn): app.add_api_route('/v1' + url, fn, methods=['GET'])\n";
    fs::write(root.join("bindings.py"), helper).unwrap();
    fs::write(root.join("main.py"), call).unwrap();
    let mut state = Inputs {
        project: Project::load(root).unwrap(),
        configuration: super::assistance::require(root).unwrap(),
        loaded: Instant::now(),
        batches: 0,
    };
    for (file, body, expected) in [
        ("main.py", call.replace("one", "two"), Some("GET /v1/two")),
        (
            "bindings.py",
            helper.replace("GET", "PUT").replace("v1", "v2"),
            Some("PUT /v2/two"),
        ),
        ("bindings.py", "def attach(*args): pass\n".into(), None),
        ("bindings.py", helper.to_owned(), Some("GET /v1/two")),
        ("main.py", call.replace("'/one'", "runtime()"), None),
    ] {
        fs::write(root.join(file), body).unwrap();
        assert!(state.refresh(root, &[file.into()]));
        let warm = analyze(root, &state.project);
        assert_eq!(warm.routes.first().map(|r| r.key()).as_deref(), expected);
        assert_eq!(
            serde_json::to_value(warm).unwrap(),
            serde_json::to_value(super::build(root).unwrap()).unwrap()
        );
        assert_eq!(super::assistance::require(root).unwrap(), config.as_bytes());
    }
}
