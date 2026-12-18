//! Static router mounts, resolved after the JS/TS syntax trees have been read.
use std::collections::{BTreeMap, BTreeSet};

type Site = (String, String);

struct Mount {
    parent: Site,
    path: String,
    copied_at: Option<usize>,
}

#[derive(Default)]
pub(in crate::map) struct Prefixes {
    incoming: BTreeMap<Site, Vec<Mount>>,
}

impl Prefixes {
    pub(in crate::map) fn add(
        &mut self,
        child: Site,
        parent: Site,
        path: String,
        copied_at: Option<usize>,
    ) {
        self.incoming.entry(child).or_default().push(Mount { parent, path, copied_at });
    }

    pub(in crate::map) fn of(&self, file: &str, receiver: &str, at: usize) -> BTreeSet<String> {
        self.prefixes(&(file.into(), receiver.into()), at, &mut BTreeSet::new(), &mut 1024)
    }

    fn prefixes<'a>(
        &'a self,
        site: &'a Site,
        at: usize,
        seen: &mut BTreeSet<&'a Site>,
        budget: &mut usize,
    ) -> BTreeSet<String> {
        if *budget == 0 || seen.len() >= 32 || !seen.insert(site) {
            return BTreeSet::new();
        }
        *budget -= 1;
        let result = if let Some(parents) = self.incoming.get(site) {
            // Express mounts a live router. Hono copies the registrations already
            // present at each mount. Offsets are comparable only within one file.
            parents.iter()
                .filter(|m| m.parent.0 != site.0 || m.copied_at.is_none_or(|copy| at < copy))
                .flat_map(|m| {
                    self.prefixes(&m.parent, m.copied_at.unwrap_or(0), seen, budget)
                        .into_iter()
                        .map(|outer| format!("{}/{}", outer.trim_end_matches('/'), m.path.trim_start_matches('/')))
                })
                .take(128)
                .collect()
        } else {
            BTreeSet::from([String::new()])
        };
        seen.remove(site);
        result
    }
}

pub(in crate::map) fn static_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains([
            '?', '*', '(', ')', '[', ']', '{', '}', '#', '+', '$', '\n', '\r',
        ])
}
