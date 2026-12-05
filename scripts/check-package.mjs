// Inspect the actual npm tarball allowlist before release. Never print file contents.
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
assert.equal(server.name, pkg.mcpName);
assert.equal(server.version, pkg.version);
assert(server.description.length <= 100);
const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
assert.equal(lock.packages[""].license, pkg.license);
const plugin = JSON.parse(readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8"));
assert.equal(plugin.version, pkg.version);
// Invoke npm's JS entrypoint directly: avoids shell quoting and Windows .cmd handling.
const npmCli = process.env.npm_execpath;
assert(npmCli, "Run with npm run check:package");
const [pack] = JSON.parse(execFileSync(process.execPath, [npmCli, "pack", "--dry-run", "--json", "--ignore-scripts"], {encoding: "utf8"}));
const files = pack.files.map(file => file.path);
assert(files.includes("dist/index.js"), "Build before packaging");
assert(files.includes("server.json"));
assert(files.includes("skills/keenetic-fundamentals/SKILL.md"));
for (const file of files) {
    assert(!/(^|\/)\.env(?:\.|$)|\.log$|\.map$|\.tgz$|(^|\/)(backups|node_modules|test|src)\//i.test(file), `Unexpected package file: ${file}`);
}
console.log(`Package checked: ${files.length} files; versions and registry identity agree.`);
