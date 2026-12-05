// Exercise the actual release payload over stdio, without contacting any router.
import {mkdtemp, readFile, readdir, realpath, rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {unpackExtension} from "@anthropic-ai/mcpb";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const server = JSON.parse(await readFile(new URL("artifacts/server.json", root), "utf8"));
const bundle = new URL("artifacts/keenetic-router-plugin.mcpb", root);
assert.equal(createHash("sha256").update(await readFile(bundle)).digest("hex"), server.packages[0].fileSha256);
assert.equal(server.version, pkg.version);
assert(server.packages[0].identifier.includes(`/v${pkg.version}/`));
const temp = await mkdtemp(path.join(os.tmpdir(), "keenetic-bundle-check-"));
try {
    assert(await unpackExtension({mcpbPath: fileURLToPath(bundle), outputDir: temp, silent: true}));
    const entries = await readdir(temp);
    const allowed = new Set(["dist", "node_modules", "skills", "examples", "docs", "README.md", "README.ru.md", "SECURITY.md", "LICENSE", "package.json", "manifest.json"]);
    assert(entries.every(entry => allowed.has(entry)), "Unexpected root file in release bundle");
    assert(!entries.includes(".env"));
    const manifest = JSON.parse(await readFile(path.join(temp, "manifest.json"), "utf8"));
    assert.equal(manifest.version, pkg.version);
    assert.equal(manifest.user_config.router_password.sensitive, true);
    assert.equal(manifest.user_config.read_only.default, true);
    for (const readOnly of [true, false]) {
        const client = new Client({name: "release-check", version: "1.0.0"});
        const transport = new StdioClientTransport({
            command: process.execPath, args: [path.join(temp, "dist/index.js")], cwd: temp,
            env: {...process.env, ROUTER_HOST: "192.0.2.1", ROUTER_LOGIN: "test", ROUTER_PASSWORD: "fake-not-a-router-secret", READ_ONLY: String(readOnly), ALLOW_DESTRUCTIVE: "false"},
            stderr: "pipe",
        });
        try {
            await client.connect(transport);
            assert.equal(client.getServerVersion().version, pkg.version);
            const {tools} = await client.listTools();
            assert(tools.some(tool => tool.name === "backup_config"));
            assert.equal(tools.find(tool => tool.name === "backup_config").annotations.readOnlyHint, false);
            assert.equal(tools.find(tool => tool.name === "backup_config").annotations.destructiveHint, false);
            for (const tool of tools.filter(tool => tool.annotations?.readOnlyHint === false && tool.name !== "backup_config")) {
                assert.equal(tool.annotations.destructiveHint, true, `Mutation annotation: ${tool.name}`);
            }
            assert.equal(tools.some(tool => tool.name === "add_route"), !readOnly);
            assert.equal(tools.some(tool => tool.name === "run_route_batch"), !readOnly);
            console.log(`Release stdio check: ${tools.length} tools; read-only=${readOnly}; version=${pkg.version}.`);
        } finally {
            await client.close();
            // The SDK exposes a separate stderr PassThrough; drain/destroy it after shutdown.
            transport.stderr?.destroy();
        }
    }
} finally {
    const resolved = await realpath(temp);
    const relative = path.relative(await realpath(os.tmpdir()), resolved);
    assert(relative.startsWith("keenetic-bundle-check-") && !relative.includes(path.sep));
    await rm(resolved, {recursive: true, force: true});
}
console.log("Release bundle checks completed; temporary files removed.");
