// Assemble from an explicit allowlist in a new temporary directory, never from the working tree.
import {cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {packExtension} from "@anthropic-ai/mcpb";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const stage = await mkdtemp(path.join(os.tmpdir(), "keenetic-mcpb-"));
const artifacts = path.join(root, "artifacts");
try {
    const configField = (title, extra = {}) => ({type: "string", title, description: title, required: true, ...extra});
    const manifest = {
        manifest_version: "0.3", name: pkg.name, version: pkg.version,
        description: pkg.description, author: {name: "Kykyryky23"},
        license: pkg.license, repository: {type: "git", url: "https://github.com/Kykyryky23/Keenetic-router-plugin"},
        keywords: pkg.keywords,
        compatibility: {runtimes: {node: ">=20"}},
        server: {
            type: "node", entry_point: "dist/index.js",
            mcp_config: {
                command: "node", args: ["${__dirname}/dist/index.js"],
                env: {
                    ROUTER_HOST: "${user_config.router_host}", ROUTER_LOGIN: "${user_config.router_login}",
                    ROUTER_PASSWORD: "${user_config.router_password}", READ_ONLY: "${user_config.read_only}",
                },
            },
        },
        user_config: {
            router_host: configField("Router LAN address", {default: "192.168.1.1"}),
            router_login: configField("Router service account"),
            router_password: configField("Router password", {sensitive: true}),
            read_only: {type: "boolean", title: "Read-only mode", description: "Omit all router mutation tools", default: true},
        },
    };
    await writeFile(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
    await writeFile(path.join(stage, "package.json"), JSON.stringify({name: pkg.name, version: pkg.version, type: "module", license: pkg.license}));
    for (const name of ["dist", "skills", "examples", "README.md", "README.ru.md", "SECURITY.md", "docs/publishing.md", "LICENSE"]) {
        await cp(path.join(root, name), path.join(stage, name), {recursive: true, filter: source => !source.endsWith(".map")});
    }
    assert(process.env.npm_execpath, "Run with npm run build:mcpb");
    const dependencies = execFileSync(process.execPath, [process.env.npm_execpath, "ls", "--omit=dev", "--all", "--parseable"], {cwd: root, encoding: "utf8"}).trim().split(/\r?\n/).slice(1);
    for (const dependency of dependencies) {
        const relative = path.relative(root, dependency);
        assert(relative.startsWith(`node_modules${path.sep}`), "Dependency escaped node_modules");
        await cp(dependency, path.join(stage, relative), {recursive: true});
    }
    await mkdir(artifacts, {recursive: true});
    const assetName = `${pkg.name}.mcpb`;
    const assetPath = path.join(artifacts, assetName);
    assert(await packExtension({extensionPath: stage, outputPath: assetPath, silent: true}), "MCPB validation/packing failed");
    const fileSha256 = createHash("sha256").update(await readFile(assetPath)).digest("hex");
    const server = JSON.parse(await readFile(path.join(root, "server.json"), "utf8"));
    server.version = pkg.version;
    server.packages = [{
        registryType: "mcpb",
        identifier: `https://github.com/Kykyryky23/Keenetic-router-plugin/releases/download/v${pkg.version}/${assetName}`,
        fileSha256, transport: {type: "stdio"},
    }];
    await writeFile(path.join(artifacts, "server.json"), JSON.stringify(server, null, 2) + "\n");
    await writeFile(path.join(artifacts, "SHA256SUMS"), `${fileSha256}  ${assetName}\n`);
    console.log(`MCPB and registry metadata ready in artifacts/ (version ${pkg.version}).`);
} finally {
    const resolved = await realpath(stage);
    const tempRoot = await realpath(os.tmpdir());
    const relative = path.relative(tempRoot, resolved);
    assert(relative.startsWith("keenetic-mcpb-") && !relative.includes(path.sep), "Refusing cleanup outside the allocated temporary directory");
    await rm(resolved, {recursive: true, force: true});
}
