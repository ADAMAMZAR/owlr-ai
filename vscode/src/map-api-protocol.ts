import type { MapModel } from "./map-layout";

type Route = MapModel["routes"][number];

/** Protocol is independent of an HTTP verb. Older snapshots omit it. */
export function protocolOf(route: Route) {
    if (route.protocol) {
        const value = route.protocol.toLowerCase();
        return value === "websocket" ? "ws" : value;
    }
    if (route.source === "codegraph") {
        if (route.method === "WS" || route.method === "WEBSOCKET") return "ws";
        if (route.method === "GRPC") return "grpc";
    }
    return "http";
}

export function httpTarget(route: Route) {
    return protocolOf(route) === "http" && route.source !== "fastapi-router";
}

export function protocolLabel(id: string) {
    return id === "grpc" ? "gRPC" : id.toUpperCase();
}

export function badge(route: Route) {
    const protocol = protocolOf(route);
    return protocol === "http" ? route.method : protocolLabel(protocol);
}

/** Keep saved HTTP targets valid, including for snapshots made before the filter. */
export function routeId(route: Route, pkg?: string) {
    const protocol = protocolOf(route);
    const method = protocol === "ws" && route.method === "WEBSOCKET" ? "WS" :
        protocol === "grpc" && route.method === "GRPC" ? "gRPC" : route.method;
    const key = [method, route.path, route.file];
    if (pkg !== undefined) key.unshift(pkg);
    if (protocol !== "http") key.push(protocol);
    return JSON.stringify(key);
}
