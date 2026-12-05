import {open} from "node:fs/promises";
import {constants} from "node:fs";
import path from "node:path";

/** POSIX only: persist the file entry first, then any newly created directory ancestry. */
export async function syncDirectoryAncestry(directory: string): Promise<void> {
    let current = path.resolve(directory);
    while (true) {
        const handle = await open(current, constants.O_RDONLY | constants.O_DIRECTORY);
        try { await handle.sync(); }
        finally { await handle.close(); }
        const parent = path.dirname(current);
        if (parent === current) return;
        current = parent;
    }
}
