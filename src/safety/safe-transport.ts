import {RouterTransport, RouterTransportError} from "../transport/types.js";
import {BackupStore} from "./backups.js";
import {performSwitch, SwitchRequest} from "../capabilities/route-switch.js";
import {DomainEdit, editDomainList} from "../capabilities/domain-list.js";
import {assertDomainGroupCreation, configText, verifyConfig} from "./config-snapshot.js";

export type WriteStatus = "applied" | "partial" | "unknown" | "error";

export interface WriteResult {
    status: WriteStatus;
    backupPath: string;
    verification: "matched" | "mismatch" | "unavailable";
    reason?: string;
}

/** A POST can be read-only. Allow only the exact read command families used by our tools. */
function isRead(command: Record<string, unknown>): boolean {
    if (JSON.stringify(command) === '{"components":{"list":{}}}') return true;
    const value = command.show;
    if (Object.keys(command).length !== 1 || !value || typeof value !== "object") return false;
    return [
        {show: {sc: {ip: {static: {}}}}},
        {show: {sc: {ip: {dhcp: {host: {}}}}}},
    ].some(read => JSON.stringify(read) === JSON.stringify(command));
}

/** Serializes mutations; backup and verification failures never trigger a repeated write. */
export class SafeRouterTransport implements RouterTransport {
    private tail: Promise<unknown> = Promise.resolve();

    constructor(private readonly inner: RouterTransport, private readonly store: BackupStore, private readonly readOnly: boolean) {
    }

    show(path: string): Promise<unknown> {
        return this.inner.show(path);
    }

    exec(command: Record<string, unknown>): Promise<unknown> {
        if (isRead(command)) return this.inner.exec(command);
        return this.enqueue(() => this.write(command));
    }

    switchRoutes(args: SwitchRequest): Promise<unknown> {
        return this.enqueue(() => performSwitch(this.inner, this.store, args));
    }

    editDomainList(args: DomainEdit): Promise<unknown> {
        return this.enqueue(() => editDomainList(this.inner, this.store, args));
    }

    private enqueue(action: () => Promise<unknown>): Promise<unknown> {
        if (this.readOnly) return Promise.reject(new RouterTransportError("READ_ONLY: router writes are disabled."));
        const next = this.tail.then(action);
        this.tail = next.catch(() => undefined);
        return next;
    }

    private async write(command: Record<string, unknown>): Promise<WriteResult> {
        const before = configText(await this.inner.show("running-config"));
        assertDomainGroupCreation(command, before);
        const backupPath = await this.store.save(before); // Fail closed on the platform-specific backup flush contract.
        let failed = false;
        try {
            await this.inner.exec(command);
        } catch {
            failed = true;
        }
        let after: string;
        try {
            after = configText(await this.inner.show("running-config"));
        } catch {
            return {
                status: "unknown",
                backupPath,
                verification: "unavailable",
                reason: "Write may have applied; read-back failed. Do not retry automatically."
            };
        }
        const verified = verifyConfig(command, before, after);
        if (verified === undefined) return {
            status: before !== after ? "partial" : "unknown",
            backupPath,
            verification: "unavailable",
            reason: "Unsupported configuration format or operation; inspect router state before retrying."
        };
        if (verified && !failed) return {status: "applied", backupPath, verification: "matched"};
        return {
            status: before !== after ? "partial" : "error", backupPath, verification: verified ? "matched" : "mismatch",
            reason: failed ? "Router request failed; configuration was read back. Inspect state before retrying." : "Read-back did not confirm the intended change. Inspect state before retrying.",
        };
    }
}
