import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {analyzeCommits} from "@semantic-release/commit-analyzer";

const configuration = JSON.parse(await readFile(new URL("../../.releaserc.json", import.meta.url), "utf8"));
const analyzer = configuration.plugins.find((entry: unknown) => Array.isArray(entry) ? entry[0] === "@semantic-release/commit-analyzer" : entry === "@semantic-release/commit-analyzer");
const options = Array.isArray(analyzer) ? analyzer[1] : {};
const cases: Array<[string, "minor" | "patch" | "major" | null]> = [
    ["feat: add capability", "minor"],
    ["fix: correct capability", "patch"],
    ["feat!: replace contract", "major"],
    ["fix(router)!: replace contract", "major"],
    ["feat: replace contract\n\nBREAKING CHANGE: incompatible contract", "major"],
    ["chore: update metadata", null],
    ["docs: clarify installation", null],
];

describe("configured automatic release version", () => {
    it.each(cases)("classifies %s as %s", async (message, expected) => {
        const release = await analyzeCommits(options, {
            cwd: fileURLToPath(new URL("../../", import.meta.url)),
            commits: [{message}],
            logger: {log() {}},
        });
        expect(release).toBe(expected);
    });
});
