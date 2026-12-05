import {describe, expect, it, vi} from "vitest";
import path from "node:path";

const openMock = vi.fn();
vi.mock("node:fs/promises", () => ({open: (...args: unknown[]) => openMock(...args)}));
const {syncDirectoryAncestry} = await import("../../src/safety/sync-directories.js");

describe("POSIX backup namespace durability", () => {
    it("syncs the containing directory and ancestors in child-to-parent order", async () => {
        const synced: string[] = [];
        const closed: string[] = [];
        openMock.mockImplementation(async (directory: string) => ({
            sync: async () => { synced.push(directory); },
            close: async () => { closed.push(directory); },
        }));
        const root = path.parse(process.cwd()).root;
        const parent = path.join(root, "new-parent");
        const directory = path.join(parent, "new-backups");
        await syncDirectoryAncestry(directory);
        expect(synced).toEqual([directory, parent, root]);
        expect(closed).toEqual(synced);
    });
    it("propagates sync failure and closes the handle instead of claiming durability", async () => {
        const close = vi.fn().mockResolvedValue(undefined);
        openMock.mockResolvedValueOnce({sync: vi.fn().mockRejectedValue(new Error("fsync failed")), close});
        await expect(syncDirectoryAncestry(process.cwd())).rejects.toThrow("fsync failed");
        expect(close).toHaveBeenCalledOnce();
    });
});
