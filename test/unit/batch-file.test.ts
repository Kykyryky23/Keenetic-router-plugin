import {describe, expect, it, vi} from "vitest";

const openMock = vi.fn();
vi.mock("node:fs/promises", () => ({open: (...args: unknown[]) => openMock(...args)}));
const {readBatchFile, MAX_ROUTE_BATCH_FILE_BYTES} = await import("../../src/tools/batch-file.js");

function file(size = 0, regular = true) {
    const handle = {stat: vi.fn().mockResolvedValue({size, isFile: () => regular}), read: vi.fn(), close: vi.fn().mockResolvedValue(undefined)};
    openMock.mockResolvedValueOnce(handle);
    return handle;
}

describe("bounded batch input", () => {
    it("rejects non-regular files without reading and closes the opened handle", async () => {
        const handle = file(0, false);
        await expect(readBatchFile("fake-device")).rejects.toThrow("regular file");
        expect(handle.read).not.toHaveBeenCalled();
        expect(handle.close).toHaveBeenCalledOnce();
    });
    it("rejects oversized regular files before allocation/read", async () => {
        const handle = file(MAX_ROUTE_BATCH_FILE_BYTES + 1);
        await expect(readBatchFile("too-large")).rejects.toThrow(/слишком большой/);
        expect(handle.read).not.toHaveBeenCalled();
        expect(handle.close).toHaveBeenCalledOnce();
    });
    it("bounds the actual read even when the file grows after stat", async () => {
        const handle = file(1);
        handle.read.mockImplementation(async (buffer: Buffer, offset: number, length: number) => {
            expect(length).toBeLessThanOrEqual(MAX_ROUTE_BATCH_FILE_BYTES + 1);
            buffer.fill(65, offset, offset + length);
            return {bytesRead: length};
        });
        await expect(readBatchFile("growing-file")).rejects.toThrow(/слишком большой/);
        expect(handle.read).toHaveBeenCalledOnce();
        expect(handle.close).toHaveBeenCalledOnce();
    });
    it("assembles short reads until EOF without reopening the path", async () => {
        const handle = file(2);
        const content = Buffer.from("ROUTE DELETE 203.0.113.0 MASK 255.255.255.0");
        handle.read.mockImplementation(async (buffer: Buffer, offset: number) => {
            const count = Math.min(7, content.length - offset);
            content.copy(buffer, offset, offset, offset + count);
            return {bytesRead: count};
        });
        await expect(readBatchFile("regular-file")).resolves.toBe(content.toString());
        expect(handle.close).toHaveBeenCalledOnce();
    });
});
