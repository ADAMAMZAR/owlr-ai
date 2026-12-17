use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::Path,
};

const SKILL: &str = include_str!("../../skills/ide-use/SKILL.md");
const NAME: &str = "ide-use";

// SHA-256 of packaged skills with LF endings. Keep old entries when
// shipping a new skill so upgrades can skip intermediate releases.
const PACKAGED: &[&str] = &[
    "070f462260b377a98c51310ec01f9cc1170d13a8d139ba84c814aa5f946767a9", // v0.1.18
    "9b615c6c35f5ae7b5c909f18fe2c9940f870d07f33fc39cb00d0e8cd3390f439", // v0.1.19
    "5ae2568abf94ec4c496a1f1c25cca5316637f2a472a6fabbfb8bfc64885a0188", // Codex live drafts
    "3b6ae50d2e7aa74ff5280ec65a16321c4485f7e52ab1efb9f46caf0e643a1624", // ide-use
    "fb103187c4ecf6298cc65b4dc5e80c61de0ec6af84b6adf0470a4b267fa81a67", // Project Map hints
    "28b1ecd5f58088be30426e9d914cfd2e621e651307842d33a5645e9692fedcef", // Explicit map setup
];

enum Skill {
    Current,
    Outdated,
    Custom,
}

fn packaged(text: &str) -> bool {
    let hash = format!("{:x}", Sha256::digest(text.as_bytes()));
    PACKAGED.contains(&hash.as_str())
}

fn classify(text: &str) -> Skill {
    let normalized = text.replace("\r\n", "\n");
    if normalized == SKILL.replace("\r\n", "\n") {
        Skill::Current
    } else if packaged(&normalized) {
        Skill::Outdated
    } else {
        Skill::Custom
    }
}

fn upgrade(path: &Path, original: &str) -> io::Result<()> {
    let dir = path.parent().unwrap();
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || !fs::symlink_metadata(dir)?.is_dir() {
        return Err(io::Error::other(format!(
            "Linked skill preserved; review {}",
            path.display()
        )));
    }
    let mut staged = tempfile::NamedTempFile::new_in(dir)?;
    staged.write_all(SKILL.as_bytes())?;
    staged.as_file().set_permissions(metadata.permissions())?;
    staged.as_file().sync_all()?;
    if fs::read_to_string(path)? != original {
        return Err(io::Error::other("Skill changed during setup; retry"));
    }
    staged.persist(path)?;
    Ok(())
}

pub(super) fn inspect(root: &Path) -> io::Result<(&'static str, bool)> {
    let path = root.join(NAME).join("SKILL.md");
    match fs::read_to_string(&path).map(|text| classify(&text)) {
        Ok(Skill::Current) => Ok(("Installed", true)),
        Ok(Skill::Outdated) => Ok(("Update available", false)),
        Ok(Skill::Custom) => Ok(("Locally modified", false)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok((
            if root.join("owlr-ai").try_exists()? || root.join("owlr-workspace").try_exists()? {
                "Legacy name; run owlr init"
            } else {
                "Not installed"
            },
            false,
        )),
        Err(e) => Err(e),
    }
}

pub(super) fn install(root: &Path) -> io::Result<(&'static str, bool)> {
    fs::create_dir_all(root)?;
    let dest = root.join(NAME);
    let path = dest.join("SKILL.md");
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join(".owlr-skill.lock"))?;
    lock.lock()?;
    let status = if !dest.try_exists()? {
        let staged = tempfile::Builder::new()
            .prefix(".owlr-setup-")
            .tempdir_in(root)?;
        fs::write(staged.path().join("SKILL.md"), SKILL)?;
        fs::rename(staged.path(), &dest)?;
        "Installed"
    } else {
        let original = fs::read_to_string(&path)?;
        match classify(&original) {
            Skill::Current => "Already installed",
            Skill::Outdated => {
                upgrade(&path, &original)?;
                "Updated"
            }
            Skill::Custom => {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!(
                        "Locally modified skill preserved; review {}",
                        path.display()
                    ),
                ));
            }
        }
    };
    let ai = retire_legacy(root, "owlr-ai")?;
    let workspace = retire_legacy(root, "owlr-workspace")?;
    Ok(match (ai, workspace) {
        (true, true) => (status, true),
        (false, true) => ("Installed; custom owlr-ai preserved", false),
        (true, false) => ("Installed; custom owlr-workspace preserved", false),
        (false, false) => (
            "Installed; custom owlr-ai and owlr-workspace preserved",
            false,
        ),
    })
}

fn retire_legacy(root: &Path, name: &str) -> io::Result<bool> {
    let old = root.join(name);
    if !old.try_exists()? {
        return Ok(true);
    }
    // Only retire an unmodified, single-file release. Never traverse linked
    // directories or remove extra files that belong to the user.
    let old_file = old.join("SKILL.md");
    if fs::symlink_metadata(&old)?.file_type().is_dir()
        && fs::read_dir(&old)?.count() == 1
        && fs::symlink_metadata(&old_file).is_ok_and(|m| m.file_type().is_file())
    {
        let bytes = fs::read(&old_file)?;
        let Ok(text) = std::str::from_utf8(&bytes) else {
            return Ok(false);
        };
        let normalized = text.replace("\r\n", "\n");
        let known = match name {
            "owlr-ai" => normalized.starts_with("---\nname: owlr-ai\n") && packaged(&normalized),
            "owlr-workspace" => {
                let hash = format!("{:x}", Sha256::digest(&bytes));
                matches!(
                    hash.as_str(),
                    "015928f26574ede046085ed1e7cf07dd5e354a84346267114a70e4328852ae03"
                        | "44423e207657b8176a180ef2fd6d275143df3e59243064170b839d0524da1a36"
                ) || normalized
                    == SKILL.replace("\r\n", "\n").replacen(
                        "name: ide-use",
                        "name: owlr-workspace",
                        1,
                    )
            }
            _ => false,
        };
        if known && fs::read(&old_file)? == bytes {
            fs::remove_file(old_file)?;
            fs::remove_dir(old)?;
            return Ok(true);
        }
    }
    Ok(false)
}

#[test]
fn current_skill_has_a_fingerprint_for_future_upgrades() {
    assert!(
        packaged(&SKILL.replace("\r\n", "\n")),
        "Add the new skill's LF-normalized SHA-256 to PACKAGED"
    );
}
