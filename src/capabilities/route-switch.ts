import {z} from "zod";
import {isDeepStrictEqual} from "node:util";
import {isIPv4} from "node:net";
import {RouterTransport, RouterTransportError} from "../transport/types.js";
import type {BackupStore} from "../safety/backups.js";
import {configText} from "../safety/config-snapshot.js";

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9._/-]*$/);
const common = {
    index: z.string().regex(/^[a-f0-9]{32}$/i),
    interface: id,
    auto: z.boolean().optional(),
    comment: z.string().regex(/^[^\x00-\x1f]*$/).optional(),
};
const binding = z.union([
    z.strictObject({...common, network: z.ipv4(), mask: z.ipv4()}),
    z.strictObject({...common, host: z.ipv4()}),
    z.strictObject({...common, group: id, comment: z.literal("").optional()}),
]);
type Binding = z.infer<typeof binding>;
export const switchFields = {
    routes: z.array(binding).min(1).max(64).describe("Exact rows returned by list_route_bindings, one source interface."),
    target: id,
    rollbackOnPartial: z.boolean().optional().describe("Authorize one inverse edit of a verified partial IP switch."),
};
const requestSchema = z.object(switchFields);
export type SwitchRequest = z.infer<typeof requestSchema>;

function refuse(): never {
    throw new RouterTransportError("Ambiguous, stale or unsupported route switch. Refresh bindings and inspect configuration.");
}

const dns = (r: Binding) => "group" in r;
const pathFor = (isDns: boolean) => isDns ? "sc/dns-proxy/route" : "sc/ip/route";
const hostMask = "255.255.255.255";
const destination = (r: Binding) => "group" in r ? r.group : "host" in r ? r.host : r.network + " " + r.mask;
const identity = (r: Binding) => "host" in r ? r.host + " " + hostMask : destination(r);

async function table(router: RouterTransport, isDns: boolean): Promise<Record<string, unknown>[]> {
    const rows = await router.show(pathFor(isDns));
    if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== "object" || Array.isArray(r))) refuse();
    return rows;
}

export async function listBindings(router: RouterTransport) {
    const items: Binding[] = [];
    let unsupported = 0;
    for (const isDns of [false, true]) {
        for (const row of await table(router, isDns)) {
            const result = binding.safeParse(row);
            if (result.success && dns(result.data) === isDns) items.push(result.data);
            else unsupported++;
        }
    }
    return {items, unsupported};
}

export function switchPayload({routes, target}: SwitchRequest) {
    const first = routes[0];
    if (first.interface === target || (dns(first) && routes.length !== 1)
        || routes.some(r => r.interface !== first.interface || dns(r) !== dns(first))
        || new Set(routes.map(identity)).size !== routes.length
        || new Set(routes.map(r => r.index)).size !== routes.length) refuse();

    const edit = {interface: target, gateway: "", reject: false};
    if ("group" in first) return {
        "dns-proxy": {
            route: {
                ...edit,
                index: first.index,
                group: first.group,
                auto: !!first.auto
            }
        }
    };
    return {ip: {route: routes.map(r => ({...r, ...edit, auto: !!r.auto, comment: r.comment ?? "", disable: false}))}};
}

// Keep the full configuration in memory only. Allow header timestamps/checksums to change.
function lines(text: string) {
    return text.split(/\r?\n/).filter(line => !line.startsWith("! $$$ "));
}

function cli(r: Binding, iface: string) {
    const prefix = dns(r) ? "    route object-group " : "ip route ";
    return prefix + destination(r) + " " + iface + (r.auto ? " auto" : "") + (r.comment ? " !" + r.comment : "");
}

function sameDestination(row: Record<string, unknown>, r: Binding) {
    if ("group" in r) return row.group === r.group;
    return identity(r) === (row.host ? row.host + " " + hostMask : row.network + " " + row.mask);
}

function matchesCliDestination(line: string, r: Binding) {
    if ("group" in r) return line.startsWith("    route object-group " + r.group + " ");
    if (!line.startsWith("ip route ")) return false;
    const [, , address, next] = line.split(/\s+/);
    // Both host and explicit /32 notation refer to the same destination.
    return identity(r) === address + " " + (isIPv4(next) ? next : hostMask);
}

async function preflight(router: RouterTransport, {routes, target}: SwitchRequest, before: string[]) {
    const rows = await table(router, dns(routes[0]));
    if (!before.includes("interface " + target)) refuse();
    for (const r of routes) {
        const matches = rows.filter(row => row.index === r.index || sameDestination(row, r));
        if (matches.length !== 1 || !isDeepStrictEqual(matches[0], r)) refuse();
        const found = before.filter(line => matchesCliDestination(line, r));
        if (found.length !== 1 || found[0] !== cli(r, r.interface)) refuse();
        if (dns(r)) {
            const parents = before.slice(0, before.indexOf(found[0])).filter(l => /^\S/.test(l));
            if (parents.at(-1) !== "dns-proxy") refuse();
        }
    }
}

// An indexed edit must preserve position, options, DNS group contents and every unrelated line.
function changedRows(before: string[], after: string[], {routes, target}: SwitchRequest) {
    const expected = [...before];
    const moved = routes.filter(r => {
        const i = before.indexOf(cli(r, r.interface));
        if (after[i] !== cli(r, target)) return false;
        expected[i] = after[i];
        return true;
    });
    return isDeepStrictEqual(expected, after) ? moved : undefined;
}

async function send(router: RouterTransport, store: BackupStore, req: SwitchRequest, snapshot: string) {
    const command = switchPayload(req);
    await preflight(router, req, lines(snapshot));
    const backupPath = await store.save(snapshot);
    let failed = false;
    try {
        await router.exec(command);
    } catch {
        failed = true;
    }
    try {
        const after = configText(await router.show("running-config"));
        return {backupPath, failed, after};
    } catch {
        return {backupPath, failed, after: undefined};
    }
}

/** Called only inside SafeRouterTransport's mutation queue. Never replay a failed request. */
export async function performSwitch(router: RouterTransport, store: BackupStore, args: SwitchRequest) {
    const req = requestSchema.parse(args);
    const snapshot = configText(await router.show("running-config"));
    const {backupPath, failed, after} = await send(router, store, req, snapshot);
    if (!after) return {status: "unknown", backupPath, verification: "unavailable"};
    const moved = changedRows(lines(snapshot), lines(after), req);
    if (!moved) return {status: "partial", backupPath, verification: "mismatch"};
    if (moved.length === req.routes.length) {
        return failed
            ? {
                status: "partial",
                backupPath,
                verification: "matched",
                reason: "Router request failed despite matching read-back. Inspect before retrying."
            }
            : {status: "applied", backupPath, verification: "matched"};
    }
    if (!moved.length) return {status: "error", backupPath, verification: "mismatch"};

    const partial = {
        status: "partial",
        backupPath,
        verification: "mismatch",
        movedBeforeRollback: moved.map(destination)
    };
    if (!req.rollbackOnPartial) return partial;
    try {
        // Never guess a replacement index or undo unrelated changes after a concurrent edit.
        // Give show/sc time to catch up with running-config before checking the inverse.
        await new Promise(resolve => setTimeout(resolve, 2100));
        const current = configText(await router.show("running-config"));
        if (!isDeepStrictEqual(lines(current), lines(after))) refuse();
        const inverse = {routes: moved.map(r => ({...r, interface: req.target})), target: moved[0].interface};
        const undo = await send(router, store, inverse, current);
        const restored = undo.after && isDeepStrictEqual(lines(undo.after), lines(snapshot));
        return {
            ...partial, rollbackBackupPath: undo.backupPath,
            rollback: restored && !undo.failed ? "restored" : "unconfirmed"
        };
    } catch {
        return {...partial, rollback: "blocked"};
    }
}
