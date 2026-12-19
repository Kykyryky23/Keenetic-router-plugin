import {describe, expect, it, vi} from "vitest";
import {listBindings, switchPayload} from "../../src/capabilities/route-switch.js";
import {SafeRouterTransport} from "../../src/safety/safe-transport.js";
import type {BackupStore} from "../../src/safety/backups.js";

const net = {
    network: "192.0.2.0",
    mask: "255.255.255.0",
    interface: "Tunnel1",
    auto: true,
    comment: "my route",
    index: "a".repeat(32)
};
const host = {host: "198.51.100.1", interface: "Tunnel1", index: "b".repeat(32)};
const group = {group: "group1", interface: "Tunnel1", auto: true, comment: "", index: "c".repeat(32)};
const args = {routes: [net, host], target: "Tunnel2"};
const before = [
    "! $$$ Last change: old", "interface Tunnel1", "interface Tunnel2",
    "ip route 192.0.2.0 255.255.255.0 Tunnel1 auto !my route",
    "ip route 198.51.100.1 Tunnel1",
    "object-group fqdn group1", "    include example.org", "dns-proxy", "    route object-group group1 Tunnel1 auto",
].join("\n");
const partial = before.replace("Tunnel1 auto", "Tunnel2 auto");
const complete = partial.replace(".1 Tunnel1", ".1 Tunnel2");

function setup(after: string, readOnly = false) {
    let current = before;
    const show = vi.fn(async (path: string): Promise<unknown> => {
        if (path === "running-config") return current;
        if (path === "sc/dns-proxy/route") return [group];
        if (path === "sc/ip/route") return [current === partial ? {...net, interface: "Tunnel2"} : net, host];
        throw Error("Unexpected read");
    });
    const exec = vi.fn(async (_command: unknown) => {
        current = current === before ? after : before;
    });
    const save = vi.fn(async (_snapshot: string) => "backup");
    const safe = new SafeRouterTransport({show, exec}, {save} as unknown as BackupStore, readOnly);
    return {safe, show, exec, save};
}

describe("indexed route switching", () => {
    it("lists only supported fields and edits by index, preserving host, auto and label", async () => {
        const {safe, exec, save} = setup(complete.replace("old", "new"));
        expect(await listBindings(safe)).toEqual({items: [net, host, group], unsupported: 0});
        expect(await safe.switchRoutes(args)).toMatchObject({status: "applied"});
        expect(save).toHaveBeenCalledWith(before);
        expect(exec).toHaveBeenCalledExactlyOnceWith({
            ip: {
                route: [
                    {...net, interface: "Tunnel2", gateway: "", reject: false, disable: false},
                    {
                        ...host,
                        interface: "Tunnel2",
                        gateway: "",
                        reject: false,
                        disable: false,
                        comment: "",
                        auto: false
                    },
                ]
            }
        });
    });

    it("distinguishes a host from a network sharing the same base address", async () => {
        const row = {...host, host: net.network};
        const snapshot = before.replace(host.host, row.host);
        const {safe, show} = setup(snapshot.replace(".0 Tunnel1\n", ".0 Tunnel2\n"));
        show.mockResolvedValueOnce(snapshot).mockResolvedValueOnce([net, row]);
        expect(await safe.switchRoutes({...args, routes: [row]})).toMatchObject({status: "applied"});
        show.mockResolvedValueOnce(snapshot + "\nip route 192.0.2.0 255.255.255.255 Tunnel1").mockResolvedValueOnce([row]);
        await expect(safe.switchRoutes({...args, routes: [row]})).rejects.toThrow("Ambiguous");
        const explicit = {...net, mask: "255.255.255.255"};
        show.mockResolvedValueOnce(snapshot.replace(net.mask, explicit.mask)).mockResolvedValueOnce([explicit]);
        await expect(safe.switchRoutes({...args, routes: [explicit]})).rejects.toThrow("Ambiguous");
        expect(() => switchPayload({...args, routes: [row, explicit]})).toThrow("Ambiguous");
    });

    it("reports matching read-back separately from a failed request", async () => {
        const {safe, exec, show} = setup(complete);
        show.mockResolvedValueOnce(before).mockResolvedValueOnce([net, host]).mockResolvedValueOnce(complete);
        exec.mockRejectedValueOnce(Error("timeout"));
        expect(await safe.switchRoutes({...args, rollbackOnPartial: true})).toMatchObject({
            status: "partial", verification: "matched", reason: expect.stringContaining("failed"),
        });
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it("edits a DNS binding without rewriting its group and rejects queued stale requests", async () => {
        const {safe, exec} = setup(before.replace("group1 Tunnel1", "group1 Tunnel2"));
        const change = {routes: [group], target: "Tunnel2"};
        const results = await Promise.allSettled([safe.switchRoutes(change), safe.switchRoutes(change)]);
        expect(results[0]).toMatchObject({value: {status: "applied"}});
        expect(results[1].status).toBe("rejected");
        expect(exec).toHaveBeenCalledExactlyOnceWith({
            "dns-proxy": {
                route: {
                    group: "group1", index: group.index, auto: true, interface: "Tunnel2", gateway: "", reject: false,
                }
            }
        });
    });

    it("blocks duplicates, unsupported options, stale metadata and read-only writes", async () => {
        for (const rows of [[net, net, host], [{...net, metric: 20}, host], [{...net, comment: "other"}, host]]) {
            const {safe, show, save, exec} = setup(complete);
            show.mockResolvedValueOnce(before).mockResolvedValueOnce(rows);
            await expect(safe.switchRoutes(args)).rejects.toThrow("Ambiguous");
            expect(save).not.toHaveBeenCalled();
            expect(exec).not.toHaveBeenCalled();
        }
        await expect(setup(complete, true).safe.switchRoutes(args)).rejects.toThrow("READ_ONLY");
        expect(() => switchPayload({...args, routes: [net, group]})).toThrow();
    });

    it("blocks writes when backup fails and never replays an unknown result", async () => {
        const {safe, save, exec} = setup("");
        save.mockRejectedValueOnce(Error("disk full"));
        await expect(safe.switchRoutes(args)).rejects.toThrow("disk full");
        expect(await safe.switchRoutes({...args, rollbackOnPartial: true})).toMatchObject({status: "unknown"});
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it.each([partial, complete.replace("my route", "lost"), complete.replace("example.org", "other.org")])(
        "never silently accepts incomplete edits or collateral changes", async after => {
            const {safe, exec} = setup(after);
            expect(await safe.switchRoutes(args)).toMatchObject({status: "partial"});
            expect(exec).toHaveBeenCalledTimes(1);
        });

    it("backs up and reverses only verified changes with explicit rollback authorization", async () => {
        vi.useFakeTimers();
        try {
            const {safe, exec, save} = setup(partial);
            const result = safe.switchRoutes({...args, rollbackOnPartial: true});
            await vi.runAllTimersAsync();
            expect(await result).toMatchObject({status: "partial", rollback: "restored"});
            expect(save).toHaveBeenNthCalledWith(2, partial);
            expect(exec).toHaveBeenCalledTimes(2);
            expect(exec.mock.calls[1][0]).toMatchObject({ip: {route: [net]}});
        } finally {
            vi.useRealTimers();
        }
    });
});
