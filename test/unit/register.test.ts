import {describe, expect, it, vi} from "vitest";
import {CallToolResultSchema} from "@modelcontextprotocol/sdk/types.js";

process.env.ROUTER_HOST ??= "192.0.2.1";
process.env.ROUTER_LOGIN ??= "admin";
process.env.ROUTER_PASSWORD ??= "test";
// Test writable handlers independently of the user's recommended read-only configuration.
// Read-only tool omission is covered explicitly with registerTools({readOnly: true}) below.
process.env.READ_ONLY = "false";

const readBatchFileMock = vi.fn();
vi.mock("../../src/tools/batch-file.js", () => ({
    readBatchFile: (...args: unknown[]) => readBatchFileMock(...args),
}));

vi.mock("../../src/logging.js", () => ({auditLog: vi.fn().mockResolvedValue(undefined)}));

const {registerTools} = await import("../../src/tools/register.js");
const {auditLog} = await import("../../src/logging.js");

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: unknown; structuredContent: unknown }>;

/** Минимальная замена McpServer: реальный SDK-объект не нужен, важно только сохранить handler по имени тула. */
function createFakeServer() {
    const handlers = new Map<string, ToolHandler>();
    return {
        fake: {
            registerTool: (name: string, _config: unknown, handler: ToolHandler) => {
                handlers.set(name, handler);
            },
        },
        handlers,
    };
}

describe("run_route_batch tool handler (через register.ts)", () => {
    it("отклонение файла не вызывает запись на роутер", async () => {
        readBatchFileMock.mockRejectedValueOnce(new Error("Файл слишком большой"));
        const {fake, handlers} = createFakeServer();
        const transport = {show: vi.fn(), exec: vi.fn()};

        registerTools(fake as any, transport as any);

        const handler = handlers.get("run_route_batch")!;
        await expect(handler({filePath: "C:\\fake\\huge.bat"})).rejects.toThrow(/слишком большой/);
        expect(transport.exec).not.toHaveBeenCalled();
        expect(auditLog).toHaveBeenLastCalledWith(expect.objectContaining({tool: "run_route_batch", result: "error"}));
    });

    it("dryRun возвращает предпросмотр без вызова transport.exec", async () => {
        readBatchFileMock.mockResolvedValue("ROUTE ADD 10.0.5.0 MASK 255.255.255.0 ISP");
        const {fake, handlers} = createFakeServer();
        const transport = {show: vi.fn(), exec: vi.fn()};

        registerTools(fake as any, transport as any);

        const handler = handlers.get("run_route_batch")!;
        const result = await handler({filePath: "C:\\fake\\routes.bat", dryRun: true});

        expect(result.structuredContent).toMatchObject({dryRun: true});
        expect(transport.exec).not.toHaveBeenCalled();
    });

    it("confirm: true реально применяет и возвращает объектную форму {results: [...]}, не голый массив", async () => {
        readBatchFileMock.mockResolvedValue("ROUTE ADD 10.0.5.0 MASK 255.255.255.0 ISP");
        const {fake, handlers} = createFakeServer();
        const transport = {
            show: vi.fn().mockResolvedValueOnce({message: ["system", "!"]})
                .mockResolvedValueOnce({message: ["system", "!", "ip route 10.0.5.0 255.255.255.0 ISP"]}),
            exec: vi.fn().mockResolvedValue({status: "ok"}),
        };

        registerTools(fake as any, transport as any, {backupStore: {save: vi.fn().mockResolvedValue("private-backup.txt")} as any});

        const handler = handlers.get("run_route_batch")!;
        const result = await handler({filePath: "C:\\fake\\routes.bat", confirm: true});

        expect(result.structuredContent).toHaveProperty("results");
        expect(Array.isArray((result.structuredContent as { results: unknown }).results)).toBe(true);
        expect(transport.exec).toHaveBeenCalledTimes(1);
        expect(result.structuredContent).toMatchObject({status: "applied"});
    });

    it("содержимое нераспознанной строки файла не попадает в текст ошибки", async () => {
        readBatchFileMock.mockResolvedValue("SECRET_TOKEN=abc123verysecret");
        const {fake, handlers} = createFakeServer();
        const transport = {show: vi.fn(), exec: vi.fn()};

        registerTools(fake as any, transport as any);

        const handler = handlers.get("run_route_batch")!;
        try {
            await handler({filePath: "C:\\fake\\not-routes.bat", dryRun: true});
            expect.unreachable("ожидалась ошибка парсинга");
        } catch (error) {
            expect(String(error)).not.toContain("abc123verysecret");
        }
        const entry = vi.mocked(auditLog).mock.calls.at(-1)?.[0];
        expect(entry).toMatchObject({tool: "run_route_batch", result: "error"});
        expect(JSON.stringify(entry)).not.toContain("abc123verysecret");
        expect(transport.exec).not.toHaveBeenCalled();
    });
});

describe("read-only registration", () => {
    it("omits all writes but retains reads and local backup", () => {
        const {fake, handlers} = createFakeServer();
        registerTools(fake as any, {show: vi.fn(), exec: vi.fn()}, {readOnly: true});
        expect(handlers.has("get_version")).toBe(true);
        expect(handlers.has("backup_config")).toBe(true);
        expect(handlers.has("list_route_bindings")).toBe(true);
        expect(handlers.has("switch_routes")).toBe(false);
        expect(handlers.has("get_domain_list")).toBe(true);
        expect(handlers.has("update_domain_list")).toBe(false);
        for (const name of ["add_route", "remove_route", "set_wifi_password", "set_wifi_enabled", "add_port_forward", "remove_port_forward", "add_domain_route", "run_route_batch", "reboot_router", "bind_route_to_vpn", "unbind_route_from_vpn"]) {
            expect(handlers.has(name)).toBe(false);
        }
    });
});

it("previews both domain commands offline and guards edits", async () => {
    const {fake, handlers} = createFakeServer();
    const router = {show: vi.fn(), exec: vi.fn()};
    registerTools(fake as any, router);
    const update = handlers.get("update_domain_list")!;
    const args = {name: "group1", expectedDomains: ["example.org"], add: ["example.net"]};
    await expect(update(args)).rejects.toThrow("confirm");
    expect((await update({...args, dryRun: true})).structuredContent).toMatchObject({
        dryRun: true, payload: {domains: ["example.org", "example.net"], commands: [{}, {}]},
    });
    await expect(update({...args, add: [], confirm: true})).rejects.toThrow();
    expect(auditLog).toHaveBeenLastCalledWith(expect.objectContaining({tool: "update_domain_list", result: "error"}));
    expect(router.show).not.toHaveBeenCalled();
    expect(router.exec).not.toHaveBeenCalled();
});

it("guards indexed route changes and previews without reading the router", async () => {
    const {fake, handlers} = createFakeServer();
    const router = {show: vi.fn(), exec: vi.fn()};
    registerTools(fake as any, router);
    const change = handlers.get("switch_routes")!;
    const args = {target: "Tunnel2", routes: [{interface: "Tunnel1", host: "192.0.2.1", index: "a".repeat(32)}]};
    await expect(change(args)).rejects.toThrow("confirm");
    const result = await change({...args, dryRun: true});
    expect(result.structuredContent).toMatchObject({dryRun: true, payload: {ip: {route: [{interface: "Tunnel2"}]}}});
    expect(router.show).not.toHaveBeenCalled();
    expect(router.exec).not.toHaveBeenCalled();
});

describe("MCP result contract", () => {
    it.each(["plain response", null, 42, true, undefined, ["one", "two"]])("wraps supported response value %j in structured content", async value => {
        const {fake, handlers} = createFakeServer();
        registerTools(fake as any, {show: vi.fn().mockResolvedValue(value), exec: vi.fn()}, {readOnly: true});
        const result = await handlers.get("get_version")!({});
        expect(CallToolResultSchema.safeParse(result).success).toBe(true);
        const parsed = CallToolResultSchema.parse(result);
        expect(JSON.parse((parsed.content[0] as { text: string }).text)).toEqual(parsed.structuredContent);
    });
    it("does not mark a diagnostic status as a failed mutation", async () => {
        const {fake, handlers} = createFakeServer();
        registerTools(fake as any, {show: vi.fn().mockResolvedValue({status: "up"}), exec: vi.fn()}, {readOnly: true});
        const result = CallToolResultSchema.parse(await handlers.get("get_version")!({}));
        expect(result.isError).not.toBe(true);
    });
});
