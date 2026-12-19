//! A reset only forgets the generated review. Bind confirmation to the exact
//! folders and configurations, without inventorying source or invoking an agent.
use super::{
    BTreeSet, Digest, Options, Path, Sha256, Value, config, configured, json, save_config,
};

pub(super) fn run(root: &Path, options: Options<'_>) -> Result<(), String> {
    let preview = options.action == Some("--reset-plan");
    if options.agent.is_some()
        || options.model.is_some()
        || options.effort.is_some()
        || options.context.is_some()
        || options.incremental
        || options.peers.len() >= 64
        || preview != options.plan_id.is_none()
    {
        return Err(crate::map::USAGE.into());
    }

    let mut digest = Sha256::new().chain_update(b"owlr-map-reset-v1");
    let mut seen = BTreeSet::new();
    let mut edits = Vec::new();
    for folder in std::iter::once(root).chain(options.peers.iter().map(Path::new)) {
        let dir = folder
            .canonicalize()
            .map_err(|_| "Workspace folder is unavailable.")?;
        if !seen.insert(dir.clone()) {
            return Err("Duplicate workspace folder.".into());
        }
        let bytes =
            configured(&dir)?.ok_or("No saved scan to reset in one of the selected folders.")?;
        let manual = without_review(&bytes)?;
        digest.update(Sha256::digest(dir.as_os_str().as_encoded_bytes()));
        digest.update(Sha256::digest(&bytes));
        edits.push((dir, bytes, manual));
    }
    let id = format!("{:x}", digest.finalize());
    let count = edits.len();
    if preview {
        println!("{}", json!({"version":1,"id":id,"repositories":count}));
        return Ok(());
    }
    if options.plan_id != Some(id.as_str()) {
        return Err("The selected folders or map settings changed. Review the reset again.".into());
    }
    for (i, (dir, bytes, manual)) in edits.into_iter().enumerate() {
        save_config(&dir, Some(&bytes), &manual)
            .map_err(|err| format!("Reset {i} of {count} project maps. {err}"))?;
    }
    println!(
        "{}",
        json!({"version":1,"initialized":false,"repositories":count})
    );
    Ok(())
}

fn without_review(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let invalid = "Cannot safely reset .owlr/project.json. Check the project configuration.";
    if !config::valid_document(bytes) {
        return Err(invalid.into());
    }
    let mut doc: Value = serde_json::from_slice(bytes).map_err(|_| invalid)?;
    doc.as_object_mut()
        .and_then(|obj| obj.remove("assisted"))
        .ok_or(invalid)?;
    let mut manual = serde_json::to_vec_pretty(&doc).map_err(|_| invalid)?;
    manual.push(b'\n');
    if !config::valid_document(&manual) {
        return Err(invalid.into());
    }
    Ok(manual)
}
