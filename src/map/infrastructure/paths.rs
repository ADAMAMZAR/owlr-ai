//! Paths written in manifests, resolved as text inside the repository. They
//! are looked up in the inventory and never used to open a file.

/// Stands for the checkout folder in pipeline variables.
pub(super) const ROOT: &str = "//root";

pub(super) fn parent(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// `None` for absolute, remote, variable or escaping paths.
pub(super) fn join(base: &str, path: &str) -> Option<String> {
    let (base, path) = match path.strip_prefix(ROOT) {
        Some(rest) => ("", rest.trim_start_matches('/')),
        None if path.starts_with('/') => return None,
        None => (base, path),
    };
    let mut parts: Vec<_> = base.split('/').filter(|p| !p.is_empty()).collect();
    for piece in path.split('/') {
        match piece {
            "." | "" => {}
            ".." => {
                parts.pop()?;
            }
            v if v.len() <= 128 && !v.contains(['$', '*', '?', '{', '}', '\\', ':', '~', '\0']) => {
                parts.push(v);
            }
            _ => return None,
        }
    }
    Some(parts.join("/"))
}
