import {describe, expect, it, vi} from "vitest";
import {z} from "zod";
import {toJsonSchemaCompat} from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import {AjvJsonSchemaValidator} from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import {editFields, getDomainList, planDomainEdit} from "../../src/capabilities/domain-list.js";
import {SafeRouterTransport} from "../../src/safety/safe-transport.js";
import type {BackupStore} from "../../src/safety/backups.js";

const name = "domain-list1";
const args = {
    name,
    expectedDomains: ["a.example.org", "b.example.org"],
    add: ["c.example.org"],
    remove: ["a.example.org"]
};
const config = (domains: string[]) => [
    "interface Tunnel1", "    private-key secret", "!", "object-group fqdn domain-list1",
    '    description "Example group"', ...domains.map(d => "    include " + d), "!",
    "object-group fqdn domain-list2", "    include other.example.org", "!",
    "dns-proxy", "    route object-group domain-list1 Tunnel1 auto",
].join("\n");
const before = config(args.expectedDomains);
const empty = config([]);
const after = config(["b.example.org", "c.example.org"]);

function setup(initial = before, readOnly = false) {
    let current = initial;
    const show = vi.fn(async () => current);
    const exec = vi.fn(async (_command: unknown) => {
        current = current === before ? empty : after;
    });
    const save = vi.fn(async (text: string) => text === before ? "original" : "intermediate");
    const safe = new SafeRouterTransport({show, exec}, {save} as unknown as BackupStore, readOnly);
    return {
        safe, show, exec, save, change: (value: string) => {
            current = value;
        }
    };
}

describe("domain list edits", () => {
    it("round-trips mixed-case names through the published MCP schema", async () => {
        const {safe} = setup(config(["A.Example.ORG"]));
        const edit = {...await getDomainList(safe, name), add: ["New.Example.NET"]};
        const validate = new AjvJsonSchemaValidator().getValidator(toJsonSchemaCompat(z.object(editFields)));
        expect(validate(edit).valid).toBe(true);
        expect(planDomainEdit(edit).domains).toEqual(["A.Example.ORG", "New.Example.NET"]);
    });

    it("reads just the requested members, backs up both states and changes only include", async () => {
        const {safe, exec, save} = setup();
        expect(await getDomainList(safe, name)).toEqual({name, expectedDomains: args.expectedDomains});
        const result = await safe.editDomainList(args);
        expect(result).toMatchObject({
            status: "applied",
            backupPath: "original",
            backups: ["original", "intermediate"]
        });
        expect(JSON.stringify(result)).not.toContain("secret");
        expect(save.mock.calls).toEqual([[before], [empty]]);
        expect(exec.mock.calls).toEqual([
            [{"object-group": {fqdn: {[name]: {include: {no: true}}}}}],
            [{"object-group": {fqdn: {[name]: {include: [{address: "b.example.org"}, {address: "c.example.org"}]}}}}],
        ]);
    });

    it("fills an existing empty list without a clear", async () => {
        const {safe, exec} = setup(empty);
        expect(await safe.editDomainList({name, expectedDomains: [], add: ["b.example.org", "c.example.org"]}))
            .toMatchObject({status: "applied"});
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it("ignores unsupported sibling names but detects quoted duplicates of the selected group", async () => {
        const {safe, change} = setup(before + "\nobject-group fqdn constructor");
        expect(await getDomainList(safe, name)).toEqual({name, expectedDomains: args.expectedDomains});
        change(before + "\nobject-group fqdn 'DOMAIN-LIST1'");
        await expect(getDomainList(safe, name)).rejects.toThrow("list_route_bindings");
    });

    it("refuses duplicate, unknown, empty and invalid changes before clear", () => {
        for (const edit of [{add: ["A.example.org"]}, {remove: ["absent.example.org"]},
            {add: [], remove: args.expectedDomains}, {add: ["invalid name"]}, {add: [], remove: []}]) {
            expect(() => planDomainEdit({...args, ...edit})).toThrow();
        }
    });

    it.each([empty, before + "\nobject-group fqdn domain-list1", before.replace("include a.", "exclude a."),
        before.replace("fqdn domain-list1", "fqdn other")])("refuses stale, ambiguous or unsupported groups", async text => {
        const {safe, exec, save} = setup(text);
        await expect(safe.editDomainList(args)).rejects.toThrow("domain list");
        expect(save).not.toHaveBeenCalled();
        expect(exec).not.toHaveBeenCalled();
    });

    it("serializes the complete edit and rejects the second stale caller", async () => {
        const {safe, exec} = setup();
        const results = await Promise.allSettled([safe.editDomainList(args), safe.editDomainList(args)]);
        expect(results[0]).toMatchObject({value: {status: "applied"}});
        expect(results[1].status).toBe("rejected");
        expect(exec).toHaveBeenCalledTimes(2);
    });

    it("stops on read-only, failed backup or drift during backup", async () => {
        await expect(setup(before, true).safe.editDomainList(args)).rejects.toThrow("READ_ONLY");
        const {safe, exec, save, change} = setup();
        save.mockRejectedValueOnce(Error("disk full"));
        await expect(safe.editDomainList(args)).rejects.toThrow("disk full");
        save.mockImplementationOnce(async () => {
            change(after);
            return "path";
        });
        await expect(safe.editDomainList(args)).rejects.toThrow("domain list");
        expect(exec).not.toHaveBeenCalled();
    });

    it("retains the original backup on a second backup failure", async () => {
        const {safe, exec, save} = setup();
        save.mockResolvedValueOnce("original").mockRejectedValueOnce(Error("disk full"));
        expect(await safe.editDomainList(args)).toMatchObject({status: "partial", backupPath: "original"});
        expect(exec).toHaveBeenCalledTimes(1);
    });

    it("does not refill after uncertain clear or rewrite after failed verification", async () => {
        const {safe, exec, change} = setup();
        exec.mockImplementationOnce(async () => change(""));
        expect(await safe.editDomainList(args)).toMatchObject({status: "unknown", backupPath: "original"});
        expect(exec).toHaveBeenCalledTimes(1);
        change(before);
        exec.mockImplementationOnce(async () => change(empty))
            .mockImplementationOnce(async () => change(after.replace("Tunnel1 auto", "Tunnel2 auto")));
        expect(await safe.editDomainList(args)).toMatchObject({status: "partial", verification: "mismatch"});
        expect(exec).toHaveBeenCalledTimes(3);
    });
});
