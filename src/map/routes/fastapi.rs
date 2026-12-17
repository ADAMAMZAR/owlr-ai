//! FastAPI path converters supported by the HTTP matcher. Declarations and
//! include order come from the same Python syntax tree as access checks.
pub(in crate::map) fn static_path(path: &str) -> Option<String> {
    if !path.starts_with('/') || path.contains(['?', '#', '*', '\r', '\n']) {
        return None;
    }
    path.split('/')
        .map(|segment| {
            if let Some(param) = segment.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                let (name, kind) = param.split_once(':').unwrap_or((param, "str"));
                if name.is_empty()
                    || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    || !matches!(kind, "str" | "int" | "float" | "uuid")
                {
                    return None;
                }
                Some(format!(":{name}"))
            } else if segment.contains(['{', '}']) {
                None
            } else {
                Some(segment.to_owned())
            }
        })
        .collect::<Option<Vec<_>>>()
        .map(|segments| segments.join("/"))
}
