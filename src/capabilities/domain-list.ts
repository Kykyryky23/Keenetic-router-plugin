import {z} from "zod";
import {isDeepStrictEqual} from "node:util";
import {RouterTransport, RouterTransportError} from "../transport/types.js";
import type {BackupStore} from "../safety/backups.js";
import {configText} from "../safety/config-snapshot.js";

export const groupName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/)
    .refine(name => !Object.hasOwn(Object.prototype, name) && name !== "prototype");
// JSON Schema patterns do not carry JavaScript's case-insensitive flag.
const domain = z.string().max(253).regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/);
const address = z.union([domain, z.ipv4()]);
export const editFields = {
    name: groupName,
    expectedDomains: z.array(address).describe("Exact ordered list from get_domain_list."),
    add: z.array(address).optional(),
    remove: z.array(address).optional(),
};
const schema = z.object(editFields);
export type DomainEdit = z.infer<typeof schema>;

function unsupportedList(): never {
    throw new RouterTransportError("Missing, ambiguous or unsupported domain list. Check the name in list_route_bindings. For unsupported formats, stop and consult the router UI.");
}

function invalidEdit(): never {
    throw new RouterTransportError("Invalid domain list edit. Check for duplicates, missing removals or an empty result.");
}

function staleList(): never {
    throw new RouterTransportError("Stale or unreadable domain list. No write sent. Check get_domain_list and review the plan again.");
}

// Keep descriptions opaque. Never return the surrounding running-config or interpolate it in errors.
function snapshot(raw: string, name: string) {
    const lines = raw.split(/\r?\n/).filter(l => !l.startsWith("! $$$ "));
    const headers = lines.flatMap((line, i) => {
        const match = /^object-group\s+fqdn\s+(.+?)\s*$/i.exec(line);
        if (!match) return [];
        const key = match[1].replace(/^(["'])(.*)\1$/, "$2");
        return key.toLowerCase() === name.toLowerCase() ? [i] : [];
    });
    if (headers.length !== 1 || lines[headers[0]] !== "object-group fqdn " + name) unsupportedList();
    const domains: string[] = [];
    const rest = lines.slice(0, headers[0] + 1);
    let i = headers[0] + 1;
    for (; i < lines.length && (!lines[i] || /^\s/.test(lines[i])); i++) {
        const line = lines[i];
        if (!line || /^    description .+$/.test(line)) {
            rest.push(line);
            continue;
        }
        const value = /^    include (\S+)$/.exec(line)?.[1];
        if (!value || !address.safeParse(value).success) unsupportedList();
        domains.push(value);
    }
    return {domains, rest: rest.concat(lines.slice(i))};
}

export async function getDomainList(router: RouterTransport, name: string) {
    const {domains} = snapshot(configText(await router.show("running-config")), name);
    return {name, expectedDomains: domains};
}

export function planDomainEdit(args: DomainEdit) {
    const {name, expectedDomains, add = [], remove = []} = schema.parse(args);
    const all = [...expectedDomains, ...add];
    if ((!add.length && !remove.length) || new Set(all.map(v => v.toLowerCase())).size !== all.length) invalidEdit();
    const kept = new Set(expectedDomains);
    for (const item of remove) if (!kept.delete(item)) invalidEdit();
    const domains = [...kept, ...add];
    if (!domains.length) invalidEdit();
    const command = (include: { no: true } | { address: string }[]) => ({"object-group": {fqdn: {[name]: {include}}}});
    const commands = expectedDomains.length ? [command({no: true})] : [];
    commands.push(command(domains.map(address => ({address}))));
    return {commands, domains};
}

/** One queued operation, two independently backed-up writes. Never retry a partial edit. */
export async function editDomainList(router: RouterTransport, store: BackupStore, args: DomainEdit) {
    const {commands, domains} = planDomainEdit(args);
    const read = async () => configText(await router.show("running-config"));
    let raw = await read();
    const initial = snapshot(raw, args.name);
    if (!isDeepStrictEqual(initial.domains, args.expectedDomains)) staleList();

    const backups: string[] = [];
    const failure = (status: "partial" | "unknown" | "error", reason: string, matched = false) => ({
        status, backupPath: backups[0], backups, reason,
        verification: matched ? "matched" : status === "unknown" ? "unavailable" : "mismatch",
    });
    for (const [i, command] of commands.entries()) {
        const next = i === commands.length - 1 ? domains : [];
        try {
            backups.push(await store.save(raw));
        } catch (error) {
            if (!i) throw error;
            return failure("partial", "List cleared. Second backup failed before refill. Inspect original backup.");
        }
        // Backup flush may take time. Recheck before either destructive step.
        let unchanged = false;
        try {
            unchanged = isDeepStrictEqual(snapshot(await read(), args.name), snapshot(raw, args.name));
        } catch { /* Treat an unreadable snapshot as unsafe to overwrite. */
        }
        if (!unchanged) {
            if (!i) staleList();
            return failure("partial", "List cleared. State changed or unreadable before refill. Inspect original backup.");
        }
        let failed = false;
        try {
            await router.exec(command);
        } catch {
            failed = true;
        }
        try {
            const after = await read();
            const state = snapshot(after, args.name);
            const matched = isDeepStrictEqual(state.rest, initial.rest) && isDeepStrictEqual(state.domains, next);
            if (!matched || failed) {
                return failure(!i && isDeepStrictEqual(state, initial) ? "error" : "partial",
                    "Stopped after a failed or unverified step. List may be empty. Check original backup.", matched);
            }
            raw = after;
        } catch {
            return failure("unknown", "Cannot verify list. It may be empty. Inspect original backup before retrying.");
        }
    }
    return {status: "applied", verification: "matched", backupPath: backups[0], backups};
}
