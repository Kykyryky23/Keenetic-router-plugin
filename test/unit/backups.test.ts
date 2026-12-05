import {mkdtemp, readFile, readdir, rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {describe, expect, it, vi} from "vitest";
import {BackupStore, backupConfig} from "../../src/safety/backups.js";

describe("local backup", () => {
    it("stores exact recovery text and only returns the path/instructions", async () => {
        const directory = await mkdtemp(path.join(os.tmpdir(), "keenetic-backup-test-"));
        try {
            const store = new BackupStore(directory);
            const text = "system\ninterface WifiMaster0/AccessPoint0\n authentication wpa-psk private-test-secret\n!";
            const transport = {show: vi.fn().mockResolvedValue(text), exec: vi.fn()};
            const result = await backupConfig(transport, store);
            expect(await readFile(result.backupPath, "utf8")).toBe(text);
            expect(JSON.stringify(result)).not.toContain("private-test-secret");
            await backupConfig(transport, store);
            expect(await readdir(directory)).toHaveLength(2);
            expect(transport.exec).not.toHaveBeenCalled();
        } finally { await rm(directory, {recursive: true, force: true}); }
    });
    it("refuses to store router secrets inside the project", async () => {
        await expect(new BackupStore(process.cwd()).save("system\n!")).rejects.toThrow("outside the project");
    });
});
