import {RouterTransportError} from "../transport/types.js";

/** Fail closed: an unreadable or empty response is not a usable recovery snapshot. */
export function configText(value: unknown): string {
    let text: string;
    if (typeof value === "string") text = value;
    else if (value && typeof value === "object" && Array.isArray((value as {message?: unknown}).message)
        && (value as {message: unknown[]}).message.every(line => typeof line === "string")) {
        text = (value as {message: string[]}).message.join("\n");
    } else throw new RouterTransportError("Unsupported running-config response; no write sent.");
    if (!text.trim() || !text.split(/\r?\n/).some(line => /^\s*(system|interface|ip|user|hostname)\b/.test(line))) {
        throw new RouterTransportError("Empty or unrecognized running-config; no write sent.");
    }
    return text;
}

/** Tokenize CLI quoting without executing it. Unknown quoting fails verification. */
function tokens(line: string): string[] {
    const result: string[] = [];
    const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^\s"']+)/gy;
    let offset = 0;
    while (offset < line.length) {
        while (/\s/.test(line[offset] ?? "") && offset < line.length) offset++;
        if (offset === line.length) break;
        pattern.lastIndex = offset;
        const match = pattern.exec(line);
        if (!match) throw new Error("Unrecognized CLI quoting");
        result.push(match[1]?.replace(/\\([\\"])/g, "$1") ?? match[2] ?? match[3]);
        offset = pattern.lastIndex;
    }
    return result;
}

function commands(text: string): string[][] {
    const result: string[][] = [];
    let context: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
        if (!raw.trim() || raw.trim().startsWith("!")) continue;
        const parts = tokens(raw.trim());
        if (!/^\s/.test(raw)) {
            context = parts[0] === "interface" || (parts[0] === "object-group" && parts[1] === "fqdn") ? parts : [];
            result.push(parts);
        } else if (context.length && parts[0] !== "exit") result.push([...context, ...parts]);
    }
    return result;
}

type Entry = Record<string, any>;
type Expectation = {prefix: string[]; absent?: boolean; exact?: boolean; destinationPort?: string; anyInterface?: boolean};
const prefixMatches = (line: string[], prefix: string[]) => prefix.every((token, i) => line[i] === token);

/** Creation is not a supported update operation; validate against the serialized fresh snapshot. */
export function assertDomainGroupCreation(payload: Entry, before: string): void {
    const groups = payload["object-group"]?.fqdn;
    if (!groups) return;
    const existing = new Set<string>();
    try {
        for (const raw of before.split(/\r?\n/)) {
            if (!/^object-group\s+fqdn(?:\s|$)/i.test(raw.trim())) continue;
            const parts = tokens(raw.trim());
            if (parts.length < 3) throw new Error("Missing group identifier");
            existing.add(parts[2]);
        }
    } catch {
        throw new RouterTransportError("Cannot establish domain-group name absence from this configuration; no router write sent.");
    }
    if (Object.keys(groups).some(name => existing.has(name))) {
        throw new RouterTransportError("Domain group already exists; creation-only operation refused, no router write sent.");
    }
}

/** Only the payload families exposed by this server are verifiable. No arbitrary RCI writes. */
function expectations(payload: Entry): Expectation[] {
    if (payload.ip?.route) return payload.ip.route.map((route: Entry) => ({
        prefix: ["ip", "route", route.network, route.mask, ...(!route.no ? [route.interface, ...(route.metric !== undefined ? [String(route.metric)] : [])] : [])],
        absent: route.no === true,
    }));
    if (payload.ip?.static) return payload.ip.static.map((rule: Entry) => ({
        // Deletions omit the interface: check all interfaces for the same protocol/port below.
        prefix: rule.no ? ["ip", "static", rule.protocol, "", String(rule.port)] :
            ["ip", "static", rule.protocol, rule.interface, String(rule.port), rule["to-address"]],
        anyInterface: rule.no === true,
        destinationPort: rule.no ? undefined : String(rule["to-port"] ?? rule.port),
        absent: rule.no === true,
    }));
    if (payload.interface) return Object.entries(payload.interface).map(([id, value]) => {
        const setting = value as Entry;
        if (setting.authentication?.["wpa-psk"]?.psk) return {
            prefix: ["interface", id, "authentication", "wpa-psk", setting.authentication["wpa-psk"].psk], exact: true,
        };
        if (setting.up) return {prefix: ["interface", id, "up"], exact: true};
        if (setting.down) return {prefix: ["interface", id, "down"], exact: true};
        throw new Error("Unsupported interface change");
    });
    if (payload["object-group"]?.fqdn && payload["dns-proxy"]?.route) {
        const route = payload["dns-proxy"].route;
        return Object.entries(payload["object-group"].fqdn).flatMap(([name, value]) => {
            const group = value as Entry;
            return [
                {prefix: ["object-group", "fqdn", name, "description", group.description], exact: true},
                ...group.include.map((item: Entry) => ({prefix: ["object-group", "fqdn", name, "include", item.address], exact: true})),
                {prefix: ["dns-proxy", "route", "object-group", name, route.interface, "auto"], exact: true},
            ];
        });
    }
    throw new Error("No verifier for this operation");
}

export function verifyConfig(payload: Entry, before: string, after: string): boolean | undefined {
    try { assertDomainGroupCreation(payload, before); }
    catch { return false; }
    try {
        const checks = expectations(payload);
        const lines = commands(after);
        if (!checks.length) return undefined;
        const matched = checks.every(check => {
            const found = lines.some(line => check.prefix.every((token, i) => (check.anyInterface && i === 3) || token === line[i])
                && (!check.exact || line.length === check.prefix.length)
                && (check.destinationPort === undefined || (line[6] === undefined || line[6].startsWith("!") ? line[4] : line[6]) === check.destinationPort));
            return check.absent ? !found : found;
        });
        if (!matched) return false;
        // Guard against accidental removal/replacement of unrelated routes or forwarding rules.
        const family = payload.ip?.route ? ["ip", "route"] : payload.ip?.static ? ["ip", "static"] : undefined;
        if (family) {
            const relevant = commands(before).filter(line => prefixMatches(line, family));
            const target = (line: string[]) => payload.ip.route
                ? payload.ip.route.some((r: Entry) => line[2] === r.network && line[3] === r.mask && (r.no || line[4] === r.interface))
                : payload.ip.static.some((r: Entry) => line[2] === r.protocol && line[4] === String(r.port) && (r.no || line[3] === r.interface));
            if (relevant.some(line => !target(line) && !lines.some(candidate => JSON.stringify(candidate) === JSON.stringify(line)))) return false;
        }
        return true;
    } catch { return undefined; }
}
