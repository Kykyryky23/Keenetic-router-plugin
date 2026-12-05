import {RciAuth} from "../auth/rci-auth.js";
import {RouterTransport, RouterTransportError} from "./types.js";

export interface RciHttpTransportOptions {
    host: string;
    port: number;
    login: string;
    password: string;
}

/**
 * RouterTransport поверх RCI HTTP API
 * SSH CLI транспорт (ssh-cli.ts) реализует тот же интерфейс — capabilities/tools
 * слой от конкретного транспорта не зависит
 */
export class RciHttpTransport implements RouterTransport {
    private readonly baseUrl: string;
    private readonly auth: RciAuth;

    constructor(options: RciHttpTransportOptions) {
        this.baseUrl = `http://${options.host}:${options.port}`;
        this.auth = new RciAuth(this.baseUrl, options.login, options.password);
    }

    async show(path: string): Promise<unknown> {
        return this.request("GET", `/rci/show/${trimSlashes(path)}`);
    }

    async exec(commandTree: Record<string, unknown>): Promise<unknown> {
        // Обязателен слэш на конце — POST /rci (без слэша) отдаёт 405 на реальном роутере,
        // хотя GET /rci/show/... без слэша работает нормально. Проверено на живом устройстве.
        return this.request("POST", "/rci/", commandTree);
    }

    private async request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
        if (!this.auth.isAuthenticated()) {
            await this.auth.login_();
        }

        const generation = this.auth.getGeneration();
        let response = await this.send(method, path, body);

        if (response.status === 401) {
            // A delayed 401 from an older request must not invalidate a refreshed session.
            if (this.auth.getGeneration() === generation) {
                this.auth.invalidate();
                await this.auth.login_();
            }
            response = await this.send(method, path, body);
        }

        if (!response.ok) {
            throw new RouterTransportError(`RCI ${method} ${path} -> HTTP ${response.status}; response body withheld because it may contain secrets.`);
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
            let result: unknown;
            try { result = await response.json(); }
            catch {
                // Native JSON SyntaxError messages can quote the secret-bearing response body.
                throw new RouterTransportError("RCI JSON response could not be decoded; response body withheld because it may contain secrets.");
            }
            if (containsRciError(result)) {
                // Router errors may echo submitted passwords: never return the raw response here.
                throw new RouterTransportError("RCI command returned an error inside HTTP 200; state may be partially changed.");
            }
            return result;
        }
        return response.text();
    }

    private send(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
        return fetch(`${this.baseUrl}${path}`, {
            method,
            headers: this.auth.buildHeaders(body !== undefined ? {"Content-Type": "application/json"} : undefined),
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
    }
}

function containsRciError(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(containsRciError);
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    if (record.status === "error" || record.level === "error" || record.error === true
        || (record.error !== undefined && record.error !== false && record.error !== null && record.error !== "")) return true;
    return Object.values(record).some(containsRciError);
}

function trimSlashes(path: string): string {
    return path.replace(/^\/+/, "");
}
