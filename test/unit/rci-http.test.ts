import {afterEach, describe, expect, it, vi} from "vitest";
import {RciHttpTransport} from "../../src/transport/rci-http.js";
import {RouterTransportError} from "../../src/transport/types.js";
import {SafeRouterTransport} from "../../src/safety/safe-transport.js";
import {BackupStore} from "../../src/safety/backups.js";

function mockResponse(opts: {
    status: number;
    contentType?: string;
    body?: unknown;
    headers?: Record<string, string>
}) {
    const headerMap = new Map(Object.entries({...(opts.contentType ? {"content-type": opts.contentType} : {}), ...(opts.headers ?? {})}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        status: opts.status,
        ok: opts.status >= 200 && opts.status < 300,
        headers: {
            get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
            has: (name: string) => headerMap.has(name.toLowerCase()),
            getSetCookie: () => [],
        },
        json: async () => opts.body ?? {},
        text: async () => (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body ?? {})),
    } as unknown as Response;
}

function stubAuthenticated(fetchMock: ReturnType<typeof vi.fn>) {
    fetchMock
        .mockResolvedValueOnce(
            mockResponse({status: 401, headers: {"x-ndm-realm": "R", "x-ndm-challenge": "C"}}),
        )
        .mockResolvedValueOnce(mockResponse({status: 200}));
}

describe("RciHttpTransport", () => {
    it("withholds malformed JSON bodies during the pre-write configuration snapshot", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(new Response("private-test-secret", {status: 200, headers: {"content-type": "application/json"}}));
        vi.stubGlobal("fetch", fetchMock);
        const inner = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        const save = vi.fn();
        const safe = new SafeRouterTransport(inner, {save} as unknown as BackupStore, false);
        const error = await safe.exec({ip: {route: [{network: "203.0.113.0", mask: "255.255.255.0", interface: "ISP"}]}}).catch(error => error);
        expect(error).toBeInstanceOf(RouterTransportError);
        expect(String(error)).toContain("response body withheld");
        expect(String(error)).not.toContain("private-test-secret");
        expect(error.cause).toBeUndefined();
        expect(save).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(3); // Auth GET/POST and snapshot only, no mutation.
    });
    it("a delayed old 401 does not invalidate a newly refreshed session", async () => {
        let authGets = 0;
        let calls = 0;
        let releaseOld401!: () => void;
        let oldRequestStarted!: () => void;
        const started = new Promise<void>(resolve => { oldRequestStarted = resolve; });
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            if (url.endsWith("/auth")) {
                if (init?.method === "POST") return mockResponse({status: 200});
                authGets++;
                return mockResponse({status: 401, headers: {"x-ndm-realm": "R", "x-ndm-challenge": `C${authGets}`}});
            }
            if (url.endsWith("/delayed")) {
                oldRequestStarted();
                return new Promise<Response>(resolve => { releaseOld401 = () => resolve(mockResponse({status: 401})); });
            }
            if (url.endsWith("/refresh") && calls++ === 0) return mockResponse({status: 401});
            return mockResponse({status: 200, contentType: "application/json", body: {ok: true}});
        });
        // Only the first delayed request waits; its retry must succeed with the fresh session.
        let delayedCalls = 0;
        vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
            if (url.endsWith("/delayed") && delayedCalls++ > 0) return Promise.resolve(mockResponse({status: 200, contentType: "application/json", body: {ok: true}}));
            return fetchMock(url, init);
        });
        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        await transport.show("initial");
        const delayed = transport.show("delayed");
        await started;
        await transport.show("refresh");
        releaseOld401();
        expect(await delayed).toEqual({ok: true});
        expect(await transport.show("later")).toEqual({ok: true});
        expect(authGets).toBe(2);
    });
    it("rejects nested RCI errors in HTTP 200 without echoing secrets", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(mockResponse({status: 200, contentType: "application/json", body: {ip: {route: [{status: "error", message: "private-test-secret"}]}}}));
        vi.stubGlobal("fetch", fetchMock);
        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        const result = await transport.exec({ip: {route: []}}).catch(error => String(error));
        expect(result).toContain("RCI command returned an error");
        expect(result).not.toContain("private-test-secret");
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("exec() отправляет POST на /rci/ с обязательным слэшем на конце", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(mockResponse({status: 200, contentType: "application/json", body: {ok: true}}));
        vi.stubGlobal("fetch", fetchMock);

        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        await transport.exec({ip: {route: []}});

        const execCall = fetchMock.mock.calls[2];
        expect(execCall[0]).toBe("http://192.0.2.1:80/rci/");
        expect((execCall[1] as RequestInit).method).toBe("POST");
    });

    it("show() запрашивает GET /rci/show/<path>", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(mockResponse({
            status: 200,
            contentType: "application/json",
            body: {version: "5.0.12"}
        }));
        vi.stubGlobal("fetch", fetchMock);

        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        const result = await transport.show("version");

        const showCall = fetchMock.mock.calls[2];
        expect(showCall[0]).toBe("http://192.0.2.1:80/rci/show/version");
        expect((showCall[1] as RequestInit).method).toBe("GET");
        expect(result).toEqual({version: "5.0.12"});
    });

    it("при 401 на обычном запросе один раз повторно логинится и повторяет запрос", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);

        fetchMock.mockResolvedValueOnce(mockResponse({status: 401}));
        fetchMock
            .mockResolvedValueOnce(mockResponse({status: 401, headers: {"x-ndm-realm": "R", "x-ndm-challenge": "C2"}}))
            .mockResolvedValueOnce(mockResponse({status: 200}));
        fetchMock.mockResolvedValueOnce(mockResponse({status: 200, contentType: "application/json", body: {ok: true}}));
        vi.stubGlobal("fetch", fetchMock);

        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        const result = await transport.show("version");

        expect(result).toEqual({ok: true});
        expect(fetchMock).toHaveBeenCalledTimes(6);
    });

    it("бросает RouterTransportError с текстом ответа при не-2xx (кроме 401-с-повтором)", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(mockResponse({status: 500, body: "internal error"}));
        vi.stubGlobal("fetch", fetchMock);

        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        await expect(transport.show("version")).rejects.toThrow(RouterTransportError);
    });

    it("возвращает text(), если content-type не application/json", async () => {
        const fetchMock = vi.fn();
        stubAuthenticated(fetchMock);
        fetchMock.mockResolvedValueOnce(mockResponse({
            status: 200,
            contentType: "text/plain",
            body: "plain text body"
        }));
        vi.stubGlobal("fetch", fetchMock);

        const transport = new RciHttpTransport({host: "192.0.2.1", port: 80, login: "admin", password: "pass"});
        const result = await transport.show("self-test");

        expect(result).toBe("plain text body");
    });
});
