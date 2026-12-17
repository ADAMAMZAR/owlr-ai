//! Local Helm charts. Templates are never rendered. A chart that declares a
//! workload is one deployment, and its values give the images by name.
use super::{Pending, Resource, images, literal, variable, workload, yaml::Node};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Charts {
    charts: BTreeMap<String, Chart>,
    /// Folder of a values file, the keys that lead to an image and its name.
    values: Vec<(String, Vec<String>, String)>,
}

#[derive(Default)]
struct Chart {
    file: String,
    name: String,
    line: usize,
    library: bool,
    /// Charts fetched from a registry, with the name used in the values.
    remote: Vec<(String, usize)>,
    workload: bool,
    /// Images written in a template, and the values that others point at.
    literal: BTreeSet<String>,
    used: BTreeSet<String>,
}

pub(super) fn values(name: &str) -> bool {
    name.starts_with("values") && (name.ends_with(".yaml") || name.ends_with(".yml"))
}

impl Charts {
    /// Whether the file only makes sense as part of a chart.
    pub fn read(&mut self, file: &str, body: &str, docs: &[Node]) -> bool {
        let (dir, name) = file.rsplit_once('/').unwrap_or(("", file));
        if let Some((chart, _)) = file.split_once("/templates/").or_else(|| file.split_once("templates/").filter(|(dir, _)| dir.is_empty())) {
            self.template(chart, body);
            return false;
        }
        let Some(doc) = docs.first() else { return false };
        if name == "Chart.yaml" {
            let chart = self.charts.entry(dir.into()).or_default();
            chart.file = file.into();
            chart.name = doc.get("name").into();
            chart.line = doc.at("name").map_or(1, |n| n.line);
            chart.library = doc.get("type") == "library";
            for item in doc.items("dependencies").iter().take(32) {
                let repository = item.get("repository");
                if !repository.is_empty() && !repository.starts_with("file:") {
                    chart.remote.push((item.get("name").into(), item.line));
                }
            }
            return true;
        }
        if values(name) {
            self.images(dir, doc, &mut Vec::new());
            return true;
        }
        false
    }

    fn template(&mut self, chart: &str, body: &str) {
        let chart = self.charts.entry(chart.into()).or_default();
        for line in body.lines() {
            if let Some(kind) = line.strip_prefix("kind:") {
                chart.workload |= workload(kind.split('#').next().unwrap_or("").trim());
            }
            let Some(image) = line.trim().trim_start_matches("- ").strip_prefix("image:") else {
                continue;
            };
            if !image.contains("{{") {
                let image = image.split(" #").next().unwrap_or("").trim().trim_matches(['"', '\'']);
                chart.literal.extend(variable(image));
                continue;
            }
            for used in image.split(".Values.").skip(1) {
                let end = used.find(|c: char| !c.is_ascii_alphanumeric() && !"._-".contains(c));
                chart.used.insert(used[..end.unwrap_or(used.len())].trim_end_matches('.').into());
            }
        }
    }

    fn images(&mut self, dir: &str, node: &Node, at: &mut Vec<String>) {
        for (key, value) in &node.fields {
            if at.len() > 5 || self.values.len() >= 512 {
                return;
            }
            at.push(key.clone());
            let lower = key.to_ascii_lowercase();
            let named = lower.ends_with("image") || (lower.contains("image") && value.text.contains('/'));
            let repository = value.get("repository");
            let image = if named && !value.text.is_empty() {
                Some(value.text.clone())
            } else if repository.is_empty() {
                None
            } else {
                let registry = value.get("registry");
                Some(if registry.is_empty() { repository.into() } else { format!("{registry}/{repository}") })
            };
            match image.and_then(|image| variable(&image)) {
                Some(image) => self.values.push((dir.into(), at.clone(), image)),
                None => self.images(dir, value, at),
            }
            at.pop();
        }
    }

    /// The images that a chart runs, from its own values and from those of
    /// the chart that contains it.
    fn runs(&self, dir: &str, chart: &Chart) -> BTreeSet<String> {
        let folder = images::leaf(dir);
        let parent = dir.strip_suffix(folder).and_then(|p| p.strip_suffix("/charts/").or((p == "charts/").then_some("")));
        let mut found = chart.literal.clone();
        let mut unused = BTreeSet::new();
        for (place, keys, image) in &self.values {
            let own = if place == dir {
                &keys[..]
            } else if Some(place.as_str()) == parent && (keys[0] == chart.name || keys[0] == folder) {
                &keys[1..]
            } else {
                continue;
            };
            let key = own.join(".");
            let hit = |used: &String| *used == key || used.strip_prefix(&key).is_some_and(|rest| rest.starts_with('.'));
            if chart.used.iter().any(hit) {
                found.insert(image.clone());
            } else {
                unused.insert(image.clone());
            }
        }
        // A helper can build the name. Then the chart's own values tell.
        if found.is_empty() { unused } else { found }
    }

    /// `declared` are the files whose workloads were read as plain manifests.
    pub fn resources(&self, declared: &BTreeSet<&str>) -> Vec<(Resource, Pending)> {
        let mut list = Vec::new();
        let names: BTreeSet<_> = self.charts.values().map(|c| c.name.as_str()).collect();
        for (dir, chart) in &self.charts {
            if chart.file.is_empty() || chart.library {
                continue;
            }
            for (name, line) in &chart.remote {
                if literal(name) && !names.contains(name.as_str()) {
                    let mut item = Resource::new(&chart.file, *line, "Kubernetes", "Chart", name);
                    item.images.push(name.clone());
                    list.push((item, Pending::default()));
                }
            }
            let templates = if dir.is_empty() { "templates/".into() } else { format!("{dir}/templates/") };
            let plain = declared.iter().any(|file| file.starts_with(&templates));
            if !chart.workload || plain || !literal(&chart.name) {
                continue;
            }
            let mut item = Resource::new(&chart.file, chart.line, "Kubernetes", "Chart", &chart.name);
            let images: Vec<_> = self.runs(dir, chart).into_iter().take(16).collect();
            for image in &images {
                item.image(images::leaf(image));
            }
            list.push((item, Pending { images, ..Pending::default() }));
        }
        list
    }
}
