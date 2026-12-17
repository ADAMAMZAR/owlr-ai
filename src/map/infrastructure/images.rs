//! Container image names, compared without contacting a registry. A part that
//! comes from a variable is written `*` and never guessed.

/// Repository of an image without its tag or digest. Names made only of
/// variables identify nothing and are dropped.
pub(super) fn reference(value: &str) -> Option<String> {
    let name = value.split('@').next()?;
    let slash = name.rfind('/').map_or(0, |i| i + 1);
    let name = name[slash..]
        .find(':')
        .map_or(name, |tag| &name[..slash + tag]);
    let name = name.strip_prefix("docker.io/").unwrap_or(name);
    let name = name.strip_prefix("library/").unwrap_or(name);
    let mut clean = String::with_capacity(name.len());
    for c in name.chars() {
        match c {
            '*' if clean.ends_with('*') => {}
            c if c.is_ascii_alphanumeric() || "*._-/:".contains(c) => {
                clean.push(c.to_ascii_lowercase());
            }
            _ => return None,
        }
    }
    let fixed = leaf(&clean).bytes().filter(u8::is_ascii_alphanumeric);
    (clean.len() <= 256 && fixed.count() >= 2).then_some(clean)
}

pub(super) fn leaf(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

fn glob(pattern: &str, text: &str) -> bool {
    let mut pieces = pattern.split('*');
    let first = pieces.next().unwrap_or("");
    let Some(mut rest) = text.strip_prefix(first) else {
        return false;
    };
    let mut pieces: Vec<_> = pieces.collect();
    let Some(last) = pieces.pop() else {
        return rest.is_empty();
    };
    for piece in pieces {
        let Some(at) = rest.find(piece) else {
            return false;
        };
        rest = &rest[at + piece.len()..];
    }
    rest.len() >= last.len() && rest.ends_with(last)
}

fn compatible(a: &str, b: &str) -> bool {
    a == b || (!b.contains('*') && glob(a, b)) || (!a.contains('*') && glob(b, a))
}

/// Whether two references can name the same image. Two different patterns
/// never match each other: `*-server` says nothing about `*-media-server`.
pub(super) fn same(a: &str, b: &str) -> bool {
    let split = |name: &str| name.len() - leaf(name).len();
    let (a, b) = (a.split_at(split(a)), b.split_at(split(b)));
    compatible(a.1, b.1) && (a.0 == "*/" || b.0 == "*/" || compatible(a.0, b.0))
}

#[test]
fn image_names_keep_their_fixed_part_and_never_match_by_chance() {
    let name = |v: &str| reference(v).unwrap_or_default();
    assert_eq!(name("localhost:5000/Team/api:1.2@sha256:ab"), "localhost:5000/team/api");
    assert_eq!(name("docker.io/library/redis:7"), "redis");
    assert_eq!(name("host/a/**-be:*"), "host/a/*-be");
    for unusable in ["*", "host/*:latest", "", "a b", "host/*-"] {
        assert_eq!(reference(unusable), None, "{unusable}");
    }
    for (a, b, expected) in [
        ("host/a/*-be", "host/a/*-be", true),
        ("host/a/*-be", "host/a/main-be", true),
        ("*/api", "ghcr.io/acme/api", true),
        ("host/a/*-be", "other/a/main-be", false),
        ("host/*-server", "host/*-media-server", false),
        ("api", "acme/api", false),
        ("acme/api", "acme/api-worker", false),
        ("acme/*", "acme/api", true),
    ] {
        assert_eq!(same(a, b), expected, "{a} {b}");
        assert_eq!(same(b, a), expected, "{b} {a}");
    }
}
