import {beforeEach, describe, expect, it, vi} from "vitest";

process.env.ROUTER_HOST ??= "192.0.2.1";
process.env.ROUTER_LOGIN ??= "admin";
process.env.ROUTER_PASSWORD ??= "test";

vi.mock("../../src/logging.js", () => ({auditLog: vi.fn().mockResolvedValue(undefined)}));

const {config} = await import("../../src/config.js");
const {runGuarded} = await import("../../src/tools/guard.js");
const {auditLog} = await import("../../src/logging.js");

describe("runGuarded", () => {
    it("audits payload preparation failure without echoing the failure text", async () => {
        const execute = vi.fn();
        await expect(runGuarded({toolName: "test_tool", tag: "write", args: {confirm: true}, buildPayload: () => { throw new Error("private-test-input"); }, execute})).rejects.toThrow("private-test-input");
        expect(execute).not.toHaveBeenCalled();
        expect(auditLog).toHaveBeenLastCalledWith(expect.objectContaining({tool: "test_tool", result: "error"}));
        expect(JSON.stringify(vi.mocked(auditLog).mock.calls.at(-1)?.[0])).not.toContain("private-test-input");
    });
    beforeEach(() => {
        config.allowDestructive = false;
        config.readOnly = false;
    });

    it("read-only blocks even an already captured write handler", async () => {
        config.readOnly = true;
        const execute = vi.fn();
        await expect(runGuarded({toolName: "add_route", tag: "write", args: {confirm: true}, buildPayload: () => ({}), execute})).rejects.toThrow("READ_ONLY");
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(["partial", "unknown", "error"] as const)("records %s without claiming applied", async status => {
        await runGuarded({toolName: "add_route", tag: "write", args: {confirm: true}, buildPayload: () => ({}), execute: async () => ({status})});
        expect(auditLog).toHaveBeenLastCalledWith(expect.objectContaining({result: status}));
    });

    it("отклоняет write-вызов без confirm, ничего не выполняя", async () => {
        const execute = vi.fn();
        await expect(
            runGuarded({
                toolName: "test_tool",
                tag: "write",
                args: {},
                buildPayload: () => ({ok: true}),
                execute,
            }),
        ).rejects.toThrow(/confirm/);
        expect(execute).not.toHaveBeenCalled();
    });

    it("dryRun возвращает payload и не выполняет execute", async () => {
        const execute = vi.fn();
        const result = await runGuarded({
            toolName: "test_tool",
            tag: "write",
            args: {dryRun: true},
            buildPayload: () => ({ok: true}),
            execute,
        });

        expect(result).toEqual({dryRun: true, payload: {ok: true}});
        expect(execute).not.toHaveBeenCalled();
    });

    it("confirm: true выполняет execute", async () => {
        const execute = vi.fn().mockResolvedValue({done: true});
        const result = await runGuarded({
            toolName: "test_tool",
            tag: "write",
            args: {confirm: true},
            buildPayload: () => ({ok: true}),
            execute,
        });

        expect(result).toEqual({done: true});
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it("destructive-вызов отклоняется, если ALLOW_DESTRUCTIVE выключен, даже с confirm: true", async () => {
        const execute = vi.fn();
        await expect(
            runGuarded({
                toolName: "reboot_router",
                tag: "destructive",
                args: {confirm: true},
                buildPayload: () => ({}),
                execute,
            }),
        ).rejects.toThrow(/ALLOW_DESTRUCTIVE/);
        expect(execute).not.toHaveBeenCalled();
    });

    it("destructive-вызов проходит, если ALLOW_DESTRUCTIVE включён и confirm: true", async () => {
        config.allowDestructive = true;
        const execute = vi.fn().mockResolvedValue({rebooted: true});
        const result = await runGuarded({
            toolName: "reboot_router",
            tag: "destructive",
            args: {confirm: true},
            buildPayload: () => ({}),
            execute,
        });
        expect(result).toEqual({rebooted: true});
    });

    it("сбой записи audit-log ПОСЛЕ успешного execute не маскирует успех операции", async () => {
        vi.mocked(auditLog).mockRejectedValueOnce(new Error("ENOSPC: диск заполнен"));
        const execute = vi.fn().mockResolvedValue({applied: true});

        const result = await runGuarded({
            toolName: "test_tool",
            tag: "write",
            args: {confirm: true},
            buildPayload: () => ({ok: true}),
            execute,
        });

        // Операция реально применилась — сбой логирования не должен превратить успех в исключение.
        expect(result).toEqual({applied: true});
    });

    it("сбой записи audit-log при реальной ошибке execute не подменяет собой содержательную ошибку", async () => {
        vi.mocked(auditLog).mockRejectedValueOnce(new Error("ENOSPC: диск заполнен"));
        const execute = vi.fn().mockRejectedValue(new Error("роутер вернул ошибку RCI"));

        await expect(
            runGuarded({
                toolName: "test_tool",
                tag: "write",
                args: {confirm: true},
                buildPayload: () => ({ok: true}),
                execute,
            }),
        ).rejects.toThrow(/роутер вернул ошибку RCI/); // не "ENOSPC" из сбоя логирования
    });
});
