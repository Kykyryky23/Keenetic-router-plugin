import {open} from "node:fs/promises";
import {constants} from "node:fs";

export const MAX_ROUTE_BATCH_FILE_BYTES = 256 * 1024;

/** Open once, reject special files without blocking on FIFOs, and bound actual bytes read. */
export async function readBatchFile(filePath: string): Promise<string> {
    const handle = await open(filePath, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK));
    try {
        const stats = await handle.stat();
        if (!stats.isFile()) throw new Error("Batch input must be a regular file.");
        if (stats.size > MAX_ROUTE_BATCH_FILE_BYTES) throw new Error("Batch-файл слишком большой (максимум 256 KiB).");
        const buffer = Buffer.alloc(MAX_ROUTE_BATCH_FILE_BYTES + 1);
        let total = 0;
        while (total < buffer.length) {
            const {bytesRead} = await handle.read(buffer, total, buffer.length - total, total);
            if (bytesRead === 0) return buffer.subarray(0, total).toString("utf8");
            total += bytesRead;
        }
        throw new Error("Batch-файл слишком большой (максимум 256 KiB), включая рост во время чтения.");
    } finally { await handle.close(); }
}
