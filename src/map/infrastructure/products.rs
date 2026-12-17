//! What well-known public images contain. A name that is not listed stays
//! unknown: an image called `acme/redis-tools` is not a database.
use super::images;
use crate::map::stores;
use serde::{Deserialize, Serialize};

/// The part that a container has in the architecture.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Service,
    Database,
    Broker,
    Proxy,
    Tool,
}

/// Looks up an image by its repository name, without registry and tag.
pub(super) fn find(image: &str) -> Option<(&'static str, Option<Role>)> {
    use Role::{Broker, Proxy, Service, Tool};
    let leaf = images::leaf(image);
    let repository = image.len() - leaf.len();
    let name = &image[..repository + leaf.find(':').unwrap_or(leaf.len())];
    if let Some(store) = stores::image(name) {
        return Some((store, Some(Role::Database)));
    }
    let (product, role) = match images::leaf(name) {
        "minio" => ("MinIO", Role::Database),
        "etcd" => ("etcd", Role::Database),
        "rabbitmq" => ("RabbitMQ", Broker),
        "kafka" | "cp-kafka" | "kafka-native" => ("Kafka", Broker),
        "redpanda" => ("Redpanda", Broker),
        "zookeeper" | "cp-zookeeper" => ("ZooKeeper", Broker),
        "nats" => ("NATS", Broker),
        "eclipse-mosquitto" => ("Mosquitto", Broker),
        "activemq-classic" | "activemq-artemis" => ("ActiveMQ", Broker),
        "nginx" | "nginx-unprivileged" => ("NGINX", Proxy),
        "traefik" => ("Traefik", Proxy),
        "caddy" => ("Caddy", Proxy),
        "haproxy" => ("HAProxy", Proxy),
        "envoy" => ("Envoy", Proxy),
        "httpd" => ("Apache", Proxy),
        "kong" => ("Kong", Proxy),
        "keycloak" => ("Keycloak", Service),
        "wildfly" => ("WildFly", Service),
        "tomcat" => ("Tomcat", Service),
        "superset" => ("Superset", Tool),
        "metabase" => ("Metabase", Tool),
        "grafana" => ("Grafana", Tool),
        "prometheus" => ("Prometheus", Tool),
        "loki" => ("Loki", Tool),
        "kibana" => ("Kibana", Tool),
        "jaeger" | "all-in-one" if name.contains("jaeger") => ("Jaeger", Tool),
        "opentelemetry-collector" | "opentelemetry-collector-contrib" => ("OpenTelemetry", Tool),
        "trino" => ("Trino", Tool),
        "drill" => ("Drill", Tool),
        "airflow" => ("Airflow", Tool),
        "n8n" => ("n8n", Tool),
        "adminer" => ("Adminer", Tool),
        "pgadmin4" => ("pgAdmin", Tool),
        "mongo-express" => ("Mongo Express", Tool),
        "phpmyadmin" => ("phpMyAdmin", Tool),
        "mailhog" | "mailpit" => ("Mail catcher", Tool),
        "python" => return Some(("Python", None)),
        "node" | "bun" | "deno" => return Some(("Node.js", None)),
        "golang" => return Some(("Go", None)),
        "rust" => return Some(("Rust", None)),
        "php" => return Some(("PHP", None)),
        "ruby" => return Some(("Ruby", None)),
        "openjdk" | "eclipse-temurin" | "amazoncorretto" => return Some(("Java", None)),
        _ => return None,
    };
    Some((product, Some(role)))
}

#[test]
fn products_are_known_by_exact_repository_names() {
    assert_eq!(find("localhost:5000/library/redis:7"), Some(("Redis", Some(Role::Database))));
    assert_eq!(find("nginx:mainline-alpine"), Some(("NGINX", Some(Role::Proxy))));
    assert_eq!(find("python:3.13-slim"), Some(("Python", None)));
    for unknown in ["acme/redis-tools:1", "*-redis", "all-in-one", "my-nginx", ""] {
        assert_eq!(find(unknown), None, "{unknown}");
    }
}
