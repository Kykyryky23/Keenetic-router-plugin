import {describe, expect, it, vi} from "vitest";
import {SafeRouterTransport} from "../../src/safety/safe-transport.js";
import {BackupStore} from "../../src/safety/backups.js";
import {verifyConfig} from "../../src/safety/config-snapshot.js";
import {buildAddDomainRoutePayload} from "../../src/capabilities/dns-routing.js";

const before = "system\n!\nip route 198.51.100.0 255.255.255.0 ISP\n!";
const after = before + "\nip route 203.0.113.0 255.255.255.0 Wireguard1\n!";
const payload = {ip: {route: [{network: "203.0.113.0", mask: "255.255.255.0", interface: "Wireguard1"}]}};

function fixture() {
    const inner = {show: vi.fn().mockResolvedValueOnce({message: before.split("\n")}).mockResolvedValueOnce({message: after.split("\n")}), exec: vi.fn().mockResolvedValue({status: "ok"})};
    const save = vi.fn().mockResolvedValue("/private/backup.txt");
    const safe = new SafeRouterTransport(inner, {save} as unknown as BackupStore, false);
    return {inner, save, safe};
}

describe("safe mutation lifecycle", () => {
    it("refuses an existing domain group before backup or mutation", async () => {
        const {safe, inner, save} = fixture();
        const change = buildAddDomainRoutePayload({name: "existing-list", description: "New", domains: ["new.example"], target: "Wireguard2"});
        const existing = 'system\nobject-group fqdn existing-list\n description Old\n include old.example\n!\ndns-proxy route object-group existing-list Wireguard1 auto';
        inner.show.mockReset().mockResolvedValue(existing);
        await expect(safe.exec(change)).rejects.toThrow("already exists");
        expect(inner.exec).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it("refuses the second of two queued creates with the same domain-group name", async () => {
        const {safe, inner, save} = fixture();
        let current = before;
        const created = before + '\nobject-group fqdn new-list\n description New\n include example.org\n!\ndns-proxy route object-group new-list Wireguard1 auto';
        inner.show.mockReset().mockImplementation(async () => current);
        inner.exec.mockImplementation(async () => { current = created; return {}; });
        const change = buildAddDomainRoutePayload({name: "new-list", description: "New", domains: ["example.org"], target: "Wireguard1"});
        const results = await Promise.allSettled([safe.exec(change), safe.exec(change)]);
        expect(results[0]).toMatchObject({status: "fulfilled", value: {status: "applied"}});
        expect(results[1]).toMatchObject({status: "rejected", reason: expect.objectContaining({message: expect.stringContaining("already exists")})});
        expect(inner.exec).toHaveBeenCalledOnce();
        expect(save).toHaveBeenCalledOnce();
        expect(verifyConfig(change, created, created)).toBe(false);
    });
    it("saves before execution, reads back, and never returns raw secrets", async () => {
        const {safe, inner, save} = fixture();
        inner.exec.mockImplementation(async () => {
            expect(save).toHaveBeenCalledWith(before);
            return {secret: "private-router-response"};
        });
        expect(await safe.exec(payload)).toEqual({status: "applied", backupPath: "/private/backup.txt", verification: "matched"});
        expect(inner.show).toHaveBeenCalledTimes(2);
    });

    it("does not write when backup fails", async () => {
        const {safe, inner, save} = fixture();
        save.mockRejectedValue(new Error("disk full"));
        await expect(safe.exec(payload)).rejects.toThrow("disk full");
        expect(inner.exec).not.toHaveBeenCalled();
    });

    it("does not write with empty/malformed configuration", async () => {
        const {safe, inner, save} = fixture();
        inner.show.mockReset().mockResolvedValue({message: []});
        await expect(safe.exec(payload)).rejects.toThrow();
        expect(inner.exec).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it("unchanged state is an error even with HTTP success", async () => {
        const {safe, inner} = fixture();
        inner.show.mockReset().mockResolvedValue(before);
        expect(await safe.exec(payload)).toMatchObject({status: "error", verification: "mismatch"});
    });

    it("reports partial after a rejected request changed configuration", async () => {
        const {safe, inner} = fixture();
        inner.exec.mockRejectedValue(new Error("RCI error"));
        expect(await safe.exec(payload)).toMatchObject({status: "partial"});
        expect(inner.exec).toHaveBeenCalledTimes(1);
    });

    it("reports unknown when read-back fails, without replaying the write", async () => {
        const {safe, inner} = fixture();
        inner.show.mockReset().mockResolvedValueOnce(before).mockRejectedValueOnce(new Error("offline"));
        expect(await safe.exec(payload)).toMatchObject({status: "unknown"});
        expect(inner.exec).toHaveBeenCalledTimes(1);
    });

    it("read-only transport rejects writes and allows only known read POSTs", async () => {
        const {inner, save} = fixture();
        const safe = new SafeRouterTransport(inner, {save} as unknown as BackupStore, true);
        await expect(safe.exec(payload)).rejects.toThrow("READ_ONLY");
        await expect(safe.exec({show: {sc: {}}, ip: {route: []}})).rejects.toThrow("READ_ONLY");
        expect(inner.exec).not.toHaveBeenCalled();
        await safe.exec({show: {sc: {ip: {static: {}}}}});
        expect(inner.exec).toHaveBeenCalledTimes(1);
        expect(save).not.toHaveBeenCalled();
    });

    it("serializes concurrent writes including their snapshots", async () => {
        const {safe, inner} = fixture();
        inner.show.mockReset().mockResolvedValue(before);
        let active = 0;
        inner.exec.mockImplementation(async () => {
            expect(active++).toBe(0);
            await new Promise(resolve => setTimeout(resolve, 5));
            active--;
            return {};
        });
        await Promise.all([safe.exec(payload), safe.exec(payload)]);
        expect(inner.exec).toHaveBeenCalledTimes(2);
    });
});

describe("configuration comparison", () => {
    it("matches user-supplied asterisks literally, not as verifier wildcards", () => {
        const change = buildAddDomainRoutePayload({name: "new-list", description: "*", domains: ["example.org"], target: "Wireguard1"});
        const wrong = before + '\nobject-group fqdn new-list\n description Other\n include example.org\n!\ndns-proxy route object-group new-list Wireguard1 auto';
        expect(verifyConfig(change, before, wrong)).toBe(false);
        expect(verifyConfig(change, before, wrong.replace("description Other", "description *"))).toBe(true);
    });
    it("does not accept unrelated route deletion as success", () => {
        expect(verifyConfig(payload, before, "system\nip route 203.0.113.0 255.255.255.0 Wireguard1")).toBe(false);
    });
    it("checks removal and does not confuse similarly named interfaces", () => {
        expect(verifyConfig(payload, before, after.replace("Wireguard1", "Wireguard10"))).toBe(false);
        expect(verifyConfig({ip: {route: [{network: "203.0.113.0", mask: "255.255.255.0", no: true}]}}, after, before)).toBe(true);
    });
    it("checks quoted wifi secrets without exposing them", () => {
        const change = {interface: {"WifiMaster0/AccessPoint1": {authentication: {"wpa-psk": {psk: "has spaces"}}}}};
        expect(verifyConfig(change, before, 'system\ninterface WifiMaster0/AccessPoint1\n authentication wpa-psk "has spaces"\n!')).toBe(true);
        expect(verifyConfig(change, before, 'system\ninterface WifiMaster0/AccessPoint1\n authentication wpa-psk encoded-value\n!')).toBe(false);
    });
    it("checks all domain entries and their DNS route binding", () => {
        const change = {"object-group": {fqdn: {"domain-list1": {description: "Example domains", include: [{address: "example.org"}, {address: "example.net"}]}}}, "dns-proxy": {route: {interface: "Wireguard1"}}};
        const text = 'system\nobject-group fqdn domain-list1\n description "Example domains"\n include example.org\n include example.net\n!\ndns-proxy route object-group domain-list1 Wireguard1 auto';
        expect(verifyConfig(change, before, text)).toBe(true);
        expect(verifyConfig(change, before, text.replace(" include example.net\n", ""))).toBe(false);
        expect(verifyConfig(change, before, text.replace("Wireguard1 auto", "Wireguard2 auto"))).toBe(false);
    });
    it("checks port remapping and removal on all interfaces", () => {
        const change = {ip: {static: [{protocol: "tcp", interface: "ISP", port: 8080, "to-address": "192.0.2.50", "to-port": 80}]}};
        const text = before + "\nip static tcp ISP 8080 192.0.2.50 80";
        expect(verifyConfig(change, before, text)).toBe(true);
        expect(verifyConfig(change, before, text.replace("192.0.2.50 80", "192.0.2.50 81"))).toBe(false);
        const removal = {ip: {static: [{protocol: "tcp", port: 8080, no: true}]}};
        expect(verifyConfig(removal, text, before)).toBe(true);
        expect(verifyConfig(removal, text, text.replace("ISP 8080", "ISP2 8080"))).toBe(false);
    });
    it("compares the effective internal port for same-port forwarding", async () => {
        const change = {ip: {static: [{protocol: "tcp", interface: "ISP", port: 8080, "to-address": "192.0.2.50", "to-port": 8080}]}};
        const wrong = before + "\nip static tcp ISP 8080 192.0.2.50 80";
        expect(verifyConfig(change, wrong, wrong)).toBe(false);
        expect(verifyConfig(change, before, before + "\nip static tcp ISP 8080 192.0.2.50")).toBe(true);
        expect(verifyConfig(change, before, before + "\nip static tcp ISP 8080 192.0.2.50 8080")).toBe(true);
        const {safe, inner} = fixture();
        inner.show.mockReset().mockResolvedValue(wrong);
        expect(await safe.exec(change)).toMatchObject({status: "error", verification: "mismatch"});
    });
    it("preserves routes on another interface to the same destination", () => {
        const original = before + "\nip route 203.0.113.0 255.255.255.0 Wireguard2";
        expect(verifyConfig(payload, original, after)).toBe(false);
    });
    it("unknown operations never produce applied", () => {
        expect(verifyConfig({system: {reboot: {}}}, before, before)).toBeUndefined();
    });
});
