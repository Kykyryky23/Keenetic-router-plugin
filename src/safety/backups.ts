import {mkdir, open, realpath, rename, rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {configText} from "./config-snapshot.js";
import {RouterTransport} from "../transport/types.js";
import {syncDirectoryAncestry} from "./sync-directories.js";

export const recoveryInstructions = "Contains router secrets. Keep this file private. To restore, connect by LAN and upload this configuration in the router web UI's System files / startup-config section, then follow the router's restart instructions. Restoring replaces the configuration and may interrupt access. Review the backup's router and timestamp first. The server never restores or saves configuration automatically.";

export class BackupStore {
    constructor(private readonly directory: string) {}

    async save(text: string): Promise<string> {
        const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
        const inside = (parent: string, child: string) => {
            const relative = path.relative(parent, child);
            return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
        };
        if (inside(projectRoot, path.resolve(this.directory))) throw new Error("BACKUP_DIR must be outside the project.");
        await mkdir(this.directory, {recursive: true, mode: 0o700});
        const directory = await realpath(this.directory);
        if (inside(await realpath(projectRoot), directory)) throw new Error("BACKUP_DIR resolves inside the project.");
        const file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.txt`);
        const partial = `${file}.partial`;
        const handle = await open(partial, "wx", 0o600);
        try {
            try {
                await handle.writeFile(text, "utf8");
                await handle.sync();
            } finally { await handle.close(); }
            await rename(partial, file);
            // POSIX requires directory fsync to persist rename and recursive mkdir entries.
            // Node on Windows cannot provide directory fsync; see the documented weaker contract.
            if (process.platform !== "win32") await syncDirectoryAncestry(directory);
        } catch (error) {
            await rm(partial, {force: true}).catch(() => undefined);
            throw error;
        }
        return file;
    }
}

export async function backupConfig(transport: RouterTransport, store: BackupStore) {
    const text = configText(await transport.show("running-config"));
    return {backupPath: await store.save(text), recoveryInstructions};
}
