//! Just enough shell to follow an image name from a variable to a build
//! command. Nothing runs. Unknown values become `*`, and neither a command
//! nor a value ever leaves this module: scripts can contain credentials.
use super::{images, paths};
use std::collections::BTreeMap;

const DEPTH: u8 = 8;
const COMMANDS: usize = 2048;

/// Raw values, expanded on use because a declaration can precede its inputs.
#[derive(Clone, Default)]
pub(super) struct Vars(BTreeMap<String, String>);

impl Vars {
    pub fn set(&mut self, name: &str, value: &str) {
        if self.0.len() < 512 && value.len() <= 4096 {
            self.0.insert(name.into(), value.into());
        }
    }

    fn get(&self, name: &str, depth: u8) -> String {
        match self.0.get(name) {
            Some(raw) if depth < DEPTH => expand(raw, self, depth + 1),
            _ => "*".into(),
        }
    }
}

pub(super) fn text(raw: &str, vars: &Vars) -> String {
    expand(raw, vars, 0)
}

fn expand(raw: &str, vars: &Vars, depth: u8) -> String {
    let mut input = Lexer { src: raw, at: 0 };
    let mut out = String::new();
    while let Some(c) = input.next() {
        if c == '$' {
            out += &input.dollar(vars, depth);
        } else {
            out.push(c);
        }
        if out.len() > 4096 {
            return "*".into();
        }
    }
    out
}

fn identifier(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

struct Lexer<'a> {
    src: &'a str,
    at: usize,
}

impl<'a> Lexer<'a> {
    fn rest(&self) -> &'a str {
        &self.src[self.at..]
    }

    fn peek(&self) -> Option<char> {
        self.rest().chars().next()
    }

    fn next(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.at += c.len_utf8();
        Some(c)
    }

    /// Everything up to `end`, which is consumed.
    fn until(&mut self, end: &str) -> &'a str {
        let rest = self.rest();
        let size = rest.find(end);
        self.at += size.map_or(rest.len(), |n| n + end.len());
        &rest[..size.unwrap_or(rest.len())]
    }

    /// The contents of a bracket whose opening was consumed.
    fn balanced(&mut self, open: char, close: char) -> &'a str {
        let start = self.at;
        let mut level = 1;
        let mut quote = None;
        while let Some(c) = self.next() {
            if c == '\\' {
                self.next();
            } else if quote == Some(c) {
                quote = None;
            } else if quote.is_none() && (c == '"' || c == '\'') {
                quote = Some(c);
            } else if quote.is_none() && c == open {
                level += 1;
            } else if quote.is_none() && c == close {
                level -= 1;
                if level == 0 {
                    return &self.src[start..self.at - c.len_utf8()];
                }
            }
        }
        &self.src[start..]
    }

    /// The value of an expansion whose `$` was consumed.
    fn dollar(&mut self, vars: &Vars, depth: u8) -> String {
        let rest = self.rest();
        if rest.starts_with("{{") {
            self.at += 2;
            return vars.get(self.until("}}").trim(), depth);
        }
        match self.peek() {
            Some('{') => {
                self.next();
                let body = self.balanced('{', '}');
                let size = body
                    .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .unwrap_or(body.len());
                let (name, change) = body.split_at(size);
                // A default applies only where the variable is unset, which a
                // declaration cannot tell. Case changes do not affect a name.
                if identifier(name)
                    && (change.is_empty()
                        || change.starts_with([':', '-'])
                            && !change[1..].starts_with(|c: char| c.is_ascii_digit())
                        || change.bytes().all(|c| c == b',' || c == b'^'))
                {
                    vars.get(name, depth)
                } else {
                    "*".into()
                }
            }
            Some('(') => {
                self.next();
                let body = self.balanced('(', ')');
                substitute(body, vars, depth + 1)
            }
            Some(c) if c.is_ascii_alphabetic() || c == '_' => {
                let size = rest
                    .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .unwrap_or(rest.len());
                self.at += size;
                vars.get(&rest[..size], depth)
            }
            _ => "*".into(),
        }
    }

    /// One simple command, and whether its output feeds the next one.
    fn command(&mut self, vars: &Vars, depth: u8) -> Option<(Vec<String>, bool)> {
        let mut words: Vec<String> = Vec::new();
        let mut word = String::new();
        let mut started = false;
        let mut piped = false;
        macro_rules! flush {
            () => {
                if started && words.len() < 256 {
                    words.push(std::mem::take(&mut word));
                }
                word.clear();
                #[allow(unused_assignments)]
                {
                    started = false;
                }
            };
        }
        while let Some(c) = self.next() {
            match c {
                '\n' | ';' | '(' | ')' | '&' | '|' => {
                    flush!();
                    if c == '|' {
                        piped = self.peek() != Some('|');
                    }
                    if !words.is_empty() {
                        if matches!(c, '&' | '|') && self.peek() == Some(c) {
                            self.next();
                        }
                        return Some((words, piped));
                    }
                }
                c if c.is_whitespace() => {
                    flush!();
                }
                '#' if !started => {
                    let line = self.rest().find('\n').unwrap_or(self.rest().len());
                    self.at += line;
                }
                '\\' => match self.next() {
                    Some('\r') if self.peek() == Some('\n') => {
                        self.next();
                    }
                    Some('\n') | None => {}
                    Some(c) => {
                        started = true;
                        word.push(c);
                    }
                },
                '\'' => {
                    started = true;
                    word += self.until("'");
                }
                '"' => {
                    started = true;
                    while let Some(c) = self.next() {
                        match c {
                            '"' => break,
                            '\\' => word.extend(self.next()),
                            '$' => word += &self.dollar(vars, depth),
                            c => word.push(c),
                        }
                    }
                }
                '`' => {
                    started = true;
                    self.until("`");
                    word.push('*');
                }
                '$' => {
                    // An unquoted value can hold several arguments.
                    let value = self.dollar(vars, depth);
                    let mut pieces = value.split_whitespace().peekable();
                    while let Some(piece) = pieces.next() {
                        started = true;
                        word += piece;
                        if pieces.peek().is_some() {
                            flush!();
                        }
                    }
                }
                '<' if self.rest().starts_with('<') && !self.rest().starts_with("<<") => {
                    self.next();
                    let mark = self.until("\n");
                    let mark = mark.split_whitespace().next().unwrap_or("");
                    let mark = mark.trim_matches(|c| matches!(c, '-' | '\'' | '"'));
                    while self.at < self.src.len() {
                        if self.until("\n").trim() == mark {
                            break;
                        }
                    }
                    flush!();
                    if !words.is_empty() {
                        return Some((words, false));
                    }
                }
                '<' | '>' => {
                    flush!();
                }
                c => {
                    started = true;
                    word.push(c);
                }
            }
            if word.len() > 4096 {
                word = "*".into();
            }
        }
        flush!();
        (!words.is_empty()).then_some((words, piped))
    }
}

// CI templates often fill a placeholder with `echo "$NAME" | sed "s/X/$Y/g"`.
// Any other command has a result only the runner knows.
fn substitute(body: &str, vars: &Vars, depth: u8) -> String {
    let unknown = || "*".to_string();
    if depth >= DEPTH {
        return unknown();
    }
    let mut input = Lexer { src: body, at: 0 };
    let Some((words, mut piped)) = input.command(vars, depth) else {
        return unknown();
    };
    if words[0] != "echo" {
        return unknown();
    }
    let mut value = words[1..]
        .iter()
        .filter(|w| !matches!(w.as_str(), "-n" | "-e"))
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    while piped {
        let Some((words, next)) = input.command(vars, depth) else {
            return unknown();
        };
        piped = next;
        match words[0].as_str() {
            "tr" if words.iter().any(|w| w.contains("upper") || w == "A-Z") => {}
            "sed" => {
                for script in words[1..].iter().filter(|w| !w.starts_with('-')) {
                    let Some(next) = replace(script, &value) else {
                        return unknown();
                    };
                    value = next;
                }
            }
            _ => return unknown(),
        }
    }
    value
}

fn replace(script: &str, value: &str) -> Option<String> {
    let body = script.strip_prefix('s')?;
    let mark = body.chars().next()?;
    let mut parts = body[mark.len_utf8()..].split(mark);
    let (from, to) = (parts.next()?, parts.next()?);
    (!from.is_empty() && !from.contains(['.', '*', '[', '^', '$', '\\', '+', '?', '(']))
        .then(|| value.replace(from, to))
}

pub(super) enum Action {
    Build {
        dockerfile: String,
        context: String,
        images: Vec<String>,
    },
    Tag {
        from: String,
        to: String,
    },
}

/// Image builds and tags in a script that starts in `dir`. A branch or a
/// condition is not evaluated: each command counts as a declaration.
pub(super) fn actions(script: &str, vars: &mut Vars, dir: &str) -> Vec<Action> {
    let mut input = Lexer { src: script, at: 0 };
    let mut dir = Some(dir.to_owned());
    let mut found = Vec::new();
    for _ in 0..COMMANDS {
        let Some((words, _)) = input.command(vars, 0) else {
            break;
        };
        let mut words = words.as_slice();
        while let [first, rest @ ..] = words {
            let keyword = matches!(
                first.as_str(),
                "if" | "then" | "else" | "elif" | "do" | "while" | "until" | "!" | "{" | "}"
                    | "time" | "sudo" | "exec" | "export" | "local" | "readonly" | "declare"
            );
            match first.split_once('=').filter(|(name, _)| identifier(name)) {
                Some((name, value)) => vars.set(name, value),
                None if keyword => {}
                None => break,
            }
            words = rest;
        }
        match words {
            [cd, target, ..] if cd == "cd" || cd == "pushd" => {
                dir = dir.and_then(|dir| paths::join(&dir, target));
            }
            [_, ..] => found.extend(dir.as_deref().and_then(|dir| image_command(words, dir))),
            [] => {}
        }
    }
    found
}

const SWITCHES: &[&str] = &[
    "--push", "--load", "--pull", "--no-cache", "--quiet", "-q", "--rm", "--force-rm",
    "--squash", "--compress", "--cache", "--cleanup", "--no-push", "--single-snapshot",
    "--reproducible", "--layers", "--debug", "-D",
];

fn image_command(words: &[String], dir: &str) -> Option<Action> {
    let program = words[0].rsplit('/').next()?;
    let kaniko = program == "executor" && words[0].contains("kaniko");
    let mut args = words[1..].iter().map(String::as_str);
    if !kaniko {
        if !matches!(program, "docker" | "podman" | "nerdctl" | "buildah") {
            return None;
        }
        let mut action = args.next()?;
        if matches!(action, "buildx" | "image" | "builder") {
            action = args.next()?;
        }
        match action {
            "build" | "bud" => {}
            "tag" => {
                return Some(Action::Tag {
                    from: images::reference(args.next()?)?,
                    to: images::reference(args.next()?)?,
                });
            }
            _ => return None,
        }
    }
    let (mut names, mut file, mut context) = (Vec::new(), None, None);
    while let Some(arg) = args.next() {
        if !arg.starts_with('-') || arg == "-" {
            // An unknown argument list is not a path.
            if context.is_none() && arg != "*" {
                context = Some(arg);
            }
            continue;
        }
        let (key, value) = match arg.split_once('=') {
            Some((key, value)) => (key, Some(value)),
            None => (arg, None),
        };
        if SWITCHES.contains(&key) {
            continue;
        }
        let Some(value) = value.or_else(|| args.next()) else {
            break;
        };
        match key {
            "-t" | "--tag" | "--destination" => names.extend(images::reference(value)),
            "-d" if kaniko => names.extend(images::reference(value)),
            "-f" | "--file" | "--dockerfile" => file = Some(value),
            "--context" | "-c" if kaniko => {
                context = Some(value.strip_prefix("dir://").unwrap_or(value));
            }
            _ => {}
        }
    }
    let context = paths::join(dir, context?)?;
    let dockerfile = match file {
        Some(file) => paths::join(if kaniko { &context } else { dir }, file)?,
        None => paths::join(&context, "Dockerfile")?,
    };
    names.truncate(16);
    Some(Action::Build {
        dockerfile,
        context,
        images: names,
    })
}

#[test]
fn scripts_resolve_names_through_variables_without_running_anything() {
    let mut vars = Vars::default();
    vars.set("IMAGE", "__REF__-api");
    vars.set("REGISTRY", "$HOST/team");
    let script = r#"
# docker build -t ignored ignored
export REF=$(echo "$BRANCH" | tr '[:upper:]' '[:lower:]')
export NAME=$(echo "$IMAGE" | sed "s/__REF__/$REF/g")
if [ -n "$X" ]; then
  docker build --platform linux/amd64 -t host/team/${NAME}:$TAG \
    -t "$REGISTRY/${NAME,,}:latest" . -f apps/api/Dockerfile ${EXTRA}
fi
docker tag host/team/$NAME:$TAG mirror/${NAME}:1 && docker push mirror/$NAME
cat <<EOF
docker build -t hidden hidden
EOF
cd services/web && docker buildx build --push -t web:1 ./
/kaniko/executor --context "$CI_PROJECT_DIR/job" --destination=job:2
docker build https://token@example.test/x.git -t remote
echo $(curl "https://user:secret@example.test/(x)") | docker login
"#;
    vars.set("CI_PROJECT_DIR", paths::ROOT);
    let mut builds = Vec::new();
    let mut tags = Vec::new();
    for action in actions(script, &mut vars, "") {
        match action {
            Action::Build { dockerfile, context, images } => {
                builds.push(format!("{dockerfile} {context} {}", images.join(",")));
            }
            Action::Tag { from, to } => tags.push((from, to)),
        }
    }
    assert_eq!(
        builds,
        [
            "apps/api/Dockerfile  host/team/*-api,*/team/*-api",
            "services/web/Dockerfile services/web web",
            "job/Dockerfile job job",
        ]
    );
    assert_eq!(tags, [("host/team/*-api".into(), "mirror/*-api".into())]);
}
