use super::*;
use std::fs;

fn snapshot(files: &[(&str, &str)]) -> Model {
    let dir = tempfile::tempdir().unwrap();
    for (name, body) in files {
        let path = dir.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
    crate::map::build(dir.path()).unwrap()
}

#[test]
fn compose_links_resolve_only_in_the_captured_inventory() {
    let files = [
        (
            "app/Dockerfile",
            "# comment\nFROM rust:1 AS build\nFROM build AS tests\nEXPOSE 9999\nFROM alpine:3\nEXPOSE 80/tcp\n",
        ),
        (
            "deploy/compose.prod.yaml",
            r#"services:
  web:
    build: ../app
    depends_on: [cache, missing]
    ports: ["127.0.0.1:8080:80"]
    environment: {TOKEN: do-not-export}
  cache:
    image: hidden.registry/vendor/cache:7
    deploy: {replicas: 2}
  external:
    image: $IMAGE
    build: ../../app
  templated:
    build: $ROOT
"#,
        ),
    ];
    let model = snapshot(&files);
    let list = &model.infrastructure;
    let service = |name: &str| list.iter().find(|r| r.name == name).unwrap();
    assert_eq!(list.len(), 5);
    assert_eq!(service("Dockerfile").line, 2);
    assert_eq!(service("Dockerfile").images, ["rust:1", "alpine:3"]);
    assert_eq!(
        service("Dockerfile").ports,
        BTreeSet::from(["80".to_owned()])
    );
    let web = service("web");
    assert_eq!(web.line, 2);
    assert!(web.ports.contains("8080:80"));
    assert_eq!(web.links.len(), 2);
    assert_eq!(list[web.links[0].target].name, "Dockerfile");
    assert_eq!(list[web.links[1].target].name, "cache");
    assert!(!web.links.iter().any(|l| l.candidate));
    assert_eq!(service("cache").replicas, Some(2));
    assert!(service("external").links.is_empty() && service("templated").links.is_empty());
    let json = serde_json::to_string(list).unwrap();
    for value in ["hidden.registry", "do-not-export", "127.0.0.1", "$IMAGE"] {
        assert!(!json.contains(value));
    }
    assert_eq!(list, &snapshot(&files).infrastructure);
    assert_eq!(serde_json::json!(model.project_profile), "infrastructure");
}

#[test]
fn manifest_links_are_namespace_scoped_candidates_with_complete_selectors() {
    let deployment = r#"apiVersion: apps/v1
kind: Deployment
metadata: {name: backend, namespace: staging}
spec:
  replicas: 0
  template:
    metadata: {labels: {app: api, tier: blue}}
    spec:
      containers:
        - image: team/api:2
          ports: [{containerPort: 8090}]
          env: [{name: KEY, value: never-export}]
"#;
    let model = snapshot(&[
        ("deploy/workload.yml", deployment),
        ("deploy/other.yml", &deployment.replace("staging", "prod")),
        ("deploy/canary.yaml", &deployment.replace("blue", "green")),
        (
            "network/resources.yaml",
            r#"apiVersion: v1
kind: Service
metadata: {name: public, namespace: staging}
spec:
  selector: {tier: blue, app: api}
  ports: [{port: 80, targetPort: 8090}]
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: edge, namespace: staging}
spec:
  defaultBackend: {service: {name: public, port: {number: 80}}}
---
apiVersion: v1
kind: Secret
metadata: {name: never-export}
"#,
        ),
    ]);
    let list = model.infrastructure;
    assert_eq!(list.len(), 5);
    let ingress = list.iter().find(|r| r.kind == "Ingress").unwrap();
    assert_eq!(ingress.line, 9);
    assert_eq!(ingress.links.len(), 1);
    let service = &list[ingress.links[0].target];
    assert!(service.ports.contains("80:8090"));
    assert_eq!(service.links.len(), 1);
    let selected = &list[service.links[0].target];
    assert_eq!(selected.file, "deploy/workload.yml");
    assert_eq!(selected.replicas, Some(0));
    assert_eq!(selected.images, ["api:2"]);
    assert!(list.iter().flat_map(|r| &r.links).all(|l| l.candidate));
    assert!(
        !serde_json::to_string(&list)
            .unwrap()
            .contains("never-export")
    );
}

#[test]
fn invalid_or_dynamic_yaml_does_not_create_resources() {
    let model = snapshot(&[
        ("compose.yml", "services: {db: {image: x}, db: {image: y}}"),
        ("compose.bad.yml", "services:\n  server: [invalid"),
        (
            "deployment.yaml",
            "apiVersion: v1\nkind: Service\nmetadata: {name: '$NAME'}\n",
        ),
        ("Dockerfile", "EXPOSE 80\n"),
        ("hints.yaml", "services: {app: {image: ui}}"),
    ]);
    assert!(model.infrastructure.is_empty());
}

fn list(model: &Model) -> Vec<String> {
    let mut found: Vec<_> = model
        .infrastructure
        .iter()
        .map(|r| {
            let name = if r.technology == "Docker" { &r.file } else { &r.name };
            r.runs.as_ref().map_or(format!("{name} -"), |runs| {
                let mark = if runs.candidate { "?" } else { "" };
                let basis = serde_json::to_value(runs.basis).unwrap();
                format!("{name} {}{mark} {}", runs.component, basis.as_str().unwrap())
            })
        })
        .collect();
    found.sort();
    found
}

const APPS: &[(&str, &str)] = &[
    ("api/package.json", "{}"),
    ("api/src/main.ts", "export const a = 1;\n"),
    ("web/package.json", "{}"),
    ("web/src/main.ts", "export const b = 1;\n"),
];

fn with_apps<'a>(files: &[(&'a str, &'a str)]) -> Model {
    snapshot(&[APPS, files].concat())
}

#[test]
fn a_gitlab_template_joins_a_compose_service_to_the_component_in_its_image() {
    let ci = r#"
variables:
  REGISTRY: registry.example.test
  DEPLOY_URL: "https://bot:hunter2-never-export@example.test/repo.git"
.changes: &changes
  rules: [{if: $CI_COMMIT_BRANCH}]
.setup: &setup
  - git clone "$DEPLOY_URL"
  - export REF=$(echo "$CI_COMMIT_REF_NAME" | tr '/' '-')
.build:
  stage: build
  before_script: *setup
  script:
    - export NAME=$(echo "$IMAGE_NAME" | sed "s/__REF__/$REF/g")
    - |
      docker build --build-arg KEY=never-export \
        -t $REGISTRY/team/${NAME}:$TAG . -f ${DOCKERFILE}
build-api:
  extends: .build
  <<: *changes
  variables: {IMAGE_NAME: "__REF__-api", DOCKERFILE: api/Dockerfile}
build-web:
  extends: [.build]
  variables: {IMAGE_NAME: "__REF__-site", DOCKERFILE: deploy/site.Dockerfile}
"#;
    let compose = r#"services:
  backend: {image: "registry.example.test/team/${BRANCH}-api:${TAG:-latest}"}
  nightly: {image: "registry.example.test/team/${BRANCH}-api:${TAG:-latest}"}
  site: {image: "registry.example.test/team/${BRANCH}-site"}
  elsewhere: {image: "other.example.test/team/${BRANCH}-api"}
  api: {image: "vendor/api:1"}
  cache: {image: "redis:7"}
"#;
    let model = with_apps(&[
        ("api/Dockerfile", "FROM node:22\nCOPY api /app\n"),
        (
            "deploy/site.Dockerfile",
            "FROM node:22 AS build\nCOPY web/package.json web/\nCOPY web/ web/\nFROM nginx\nCOPY --from=build /web /www\n",
        ),
        (".gitlab-ci.yml", ci),
        ("compose.yaml", compose),
    ]);
    // A service called like a component is not evidence, and neither is the
    // same image name in another registry.
    assert_eq!(
        list(&model),
        [
            "api -",
            "api/Dockerfile api copy",
            "backend api image",
            "cache -",
            "deploy/site.Dockerfile web copy",
            "elsewhere -",
            "nightly api image",
            "site web image",
        ]
    );
    let docker = model
        .infrastructure
        .iter()
        .find(|r| r.file == "api/Dockerfile")
        .unwrap();
    assert_eq!(docker.builds.len(), 1);
    assert_eq!(docker.builds[0].name, "build-api");
    assert_eq!(docker.builds[0].file, ".gitlab-ci.yml");
    let json = serde_json::to_string(&model).unwrap();
    for hidden in ["never-export", "example.test", "git clone", "__REF__"] {
        assert!(!json.contains(hidden), "{hidden}");
    }
}

#[test]
fn github_workflows_resolve_matrices_actions_and_working_directories() {
    let workflow = r#"
env: {OWNER: ghcr.io/acme}
jobs:
  images:
    strategy:
      matrix:
        include:
          - {app: api, image: server}
          - {app: web, image: site}
    steps:
      - id: meta
        uses: docker/metadata-action@v5
        with: {images: "${{ env.OWNER }}/${{ matrix.image }}"}
      - uses: docker/build-push-action@v6
        with:
          context: ./${{ matrix.app }}
          tags: ${{ steps.meta.outputs.tags }}
  tools:
    steps:
      - working-directory: jobs
        run: docker build -t ghcr.io/acme/jobs:${GITHUB_SHA} .
"#;
    let model = with_apps(&[
        ("api/Dockerfile", "FROM node:22\nCOPY . .\n"),
        ("web/Dockerfile", "FROM node:22\nCOPY package*.json ./\nCOPY src src\n"),
        ("jobs/Dockerfile", "FROM python:3\nCOPY missing /x\n"),
        (".github/workflows/release.yml", workflow),
        (
            "k8s/all.yaml",
            "apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: front}\nspec:\n  template:\n    spec: {containers: [{image: 'ghcr.io/acme/site:3'}]}\n---\napiVersion: batch/v1\nkind: CronJob\nmetadata: {name: sync}\nspec: {jobTemplate: {spec: {template: {spec: {containers: [{image: ghcr.io/acme/server}]}}}}}\n",
        ),
    ]);
    assert_eq!(
        list(&model),
        [
            "api/Dockerfile api copy",
            "front web image",
            "jobs/Dockerfile -",
            "sync api image",
            "web/Dockerfile web copy",
        ]
    );
    let jobs: Vec<_> = model
        .infrastructure
        .iter()
        .flat_map(|r| r.builds.iter().map(|b| (r.file.as_str(), b.name.as_str())))
        .collect();
    assert!(jobs.contains(&("jobs/Dockerfile", "tools")));
    assert!(jobs.contains(&("web/Dockerfile", "images")));
}

#[test]
fn builds_and_mounts_connect_containers_but_ambiguous_copies_do_not() {
    let model = with_apps(&[
        ("api/Dockerfile", "FROM node:22\nCMD [\"node\"]\n"),
        ("all.Dockerfile", "FROM node:22\nCOPY . .\n"),
        ("both.Dockerfile", "FROM node:22\nCOPY api api\nCOPY web web\n"),
        (
            "docker-compose.yml",
            "services:\n  one: {build: api}\n  two: {build: {context: ., dockerfile: all.Dockerfile}}\n  three: {image: node, volumes: ['./web:/app', 'data:/data']}\n  four: {image: local/api, build: ./api}\n  five: {image: local/api}\n",
        ),
    ]);
    assert_eq!(
        list(&model),
        [
            "all.Dockerfile -",
            "api/Dockerfile api? location",
            "both.Dockerfile -",
            "five api? image",
            "four api? build",
            "one api? build",
            "three web? mount",
            "two -",
        ]
    );
    // A single application is the whole project, also without a subfolder.
    let sole = snapshot(&[
        ("package.json", "{}"),
        ("src/main.ts", "export const a = 1;\n"),
        ("Dockerfile", "FROM node:22\nCOPY . .\n"),
        ("compose.yaml", "services: {app: {build: .}}\n"),
    ]);
    assert_eq!(list(&sole), ["Dockerfile  copy", "app  build"]);
}

#[test]
fn assisted_choices_fill_gaps_without_replacing_evidence() {
    let config = r#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[],"containers":[
        {"file":"compose.yaml","name":"shop","component":"web"},
        {"file":"compose.yaml","name":"server","component":"web"},
        {"file":"compose.yaml","name":"gone","component":"web"},
        {"file":"compose.yaml","name":"cache","component":"missing"}]}}"#;
    let model = with_apps(&[
        (".owlr/project.json", config),
        ("api/Dockerfile", "FROM node:22\nCOPY . .\n"),
        (
            "compose.yaml",
            "services: {shop: {image: acme/shop}, server: {build: api}, cache: {image: redis}}\n",
        ),
    ]);
    assert_eq!(
        list(&model),
        ["api/Dockerfile api copy", "cache -", "server api build", "shop web? assisted"]
    );
}

#[test]
fn local_charts_run_the_images_that_their_templates_use() {
    let deployment = |name: &str, images: &[&str]| {
        let list: String = images.iter().map(|i| format!("        - name: main\n          image: {i}\n")).collect();
        format!("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{{{ .Release.Name }}}}-{name}\nspec:\n  template:\n    spec:\n      containers:\n{list}")
    };
    let used = |key: &str| format!("\"{{{{ .Values.{key}.repository }}}}:{{{{ .Values.{key}.tag | default \"1\" }}}}\"");
    let api = deployment("api", &[&used("image"), "busybox:1"]);
    let site = deployment("site", &[&used("main.image")]);
    let ci = "build:\n  script:\n    - docker build -t registry.example.test/acme/server:1 api\n    - docker build -t registry.example.test/acme/site:1 web\n";
    let model = with_apps(&[
        ("api/Dockerfile", "FROM node:22\nCOPY . .\n"),
        ("web/Dockerfile", "FROM node:22\nCOPY . .\n"),
        (".gitlab-ci.yml", ci),
        (
            "deploy/Chart.yaml",
            "apiVersion: v2\nname: shop\ndependencies:\n  - {name: redis, version: 1, repository: 'https://charts.example.test'}\n  - {name: site, version: 1, repository: 'file://charts/site'}\n",
        ),
        // Helm accepts a repeated key. The values of the parent apply.
        (
            "deploy/values.yaml",
            "token: never-export\ntoken: never-export\nsite:\n  main:\n    image: {repository: registry.example.test/acme/site, tag: 1}\n",
        ),
        ("deploy/charts/site/Chart.yaml", "apiVersion: v2\nname: site\n"),
        ("deploy/charts/site/templates/app.yaml", &site),
        ("deploy/charts/api/Chart.yaml", "apiVersion: v2\nname: api\n"),
        (
            "deploy/charts/api/values.yaml",
            "image: {registry: registry.example.test, repository: acme/server}\nother: {repository: registry.example.test/acme/site}\n",
        ),
        ("deploy/charts/api/templates/app.yaml", &api),
        ("deploy/charts/common/Chart.yaml", "apiVersion: v2\nname: common\ntype: library\n"),
        ("deploy/charts/common/templates/app.yaml", &api),
        ("deploy/charts/config/Chart.yaml", "apiVersion: v2\nname: config\n"),
        ("deploy/charts/config/templates/map.yaml", "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: '{{ .Release.Name }}'}\n"),
    ]);
    assert_eq!(
        list(&model),
        ["api api image", "api/Dockerfile api copy", "redis -", "site web image", "web/Dockerfile web copy"]
    );
    let chart = |name: &str| model.infrastructure.iter().find(|r| r.kind == "Chart" && r.name == name).unwrap();
    assert_eq!(chart("api").images, ["busybox", "server"]);
    assert_eq!((chart("site").file.as_str(), chart("site").line), ("deploy/charts/site/Chart.yaml", 2));
    assert_eq!((chart("redis").product.as_deref(), chart("redis").role), (Some("Redis"), Some(Role::Database)));
    let json = serde_json::to_string(&model).unwrap();
    assert!(!json.contains("never-export") && !json.contains("example.test"));
}

#[test]
fn known_images_have_a_product_and_a_folder_with_its_own_image_is_an_application() {
    let model = with_apps(&[
        ("jobs/Dockerfile", "FROM python:3\nCOPY . .\n"),
        ("jobs/run.py", "print(1)\n"),
        ("unused/Dockerfile", "FROM python:3\nCOPY . .\n"),
        ("unused/run.py", "print(1)\n"),
        (
            "compose.yaml",
            "services:\n  store: {image: 'mirror.example.test/library/postgres:17'}\n  edge: {image: 'traefik:v3'}\n  queue: {image: rabbitmq}\n  mine: {image: acme/postgres-tools}\n  jobs: {build: jobs}\n",
        ),
    ]);
    let found = |name: &str| {
        let r = model.infrastructure.iter().find(|r| r.name == name).unwrap();
        (r.product.as_deref(), r.role)
    };
    assert_eq!(found("store"), (Some("PostgreSQL"), Some(Role::Database)));
    assert_eq!(found("edge"), (Some("Traefik"), Some(Role::Proxy)));
    assert_eq!(found("queue"), (Some("RabbitMQ"), Some(Role::Broker)));
    assert_eq!(found("mine"), (None, None));
    assert!(list(&model).contains(&"jobs jobs build".to_owned()));
    let packages: BTreeSet<_> = model.module_packages.values().map(String::as_str).collect();
    assert!(packages.contains("jobs") && !packages.contains("unused"));
}

#[test]
fn an_assisted_role_describes_an_image_but_never_replaces_a_known_one() {
    let config = r#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[],"containers":[
        {"file":"compose.yaml","name":"ledger","role":"database"},
        {"file":"compose.yaml","name":"cache","role":"tool"},
        {"file":"compose.yaml","name":"both","role":"tool","component":"web"},
        {"file":"compose.yaml","name":"none"}]}}"#;
    let model = with_apps(&[
        (".owlr/project.json", config),
        (
            "compose.yaml",
            "services: {ledger: {image: acme/ledger}, cache: {image: redis}, both: {image: acme/both}, none: {image: acme/none}}\n",
        ),
    ]);
    let role = |name: &str| model.infrastructure.iter().find(|r| r.name == name).unwrap().role;
    assert_eq!(role("ledger"), Some(Role::Database));
    assert_eq!(role("cache"), Some(Role::Database));
    assert_eq!((role("both"), role("none")), (None, None));
    assert!(model.infrastructure.iter().all(|r| r.runs.is_none()));
}
