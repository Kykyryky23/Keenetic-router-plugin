import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {analyzeCommits} from "@semantic-release/commit-analyzer";
import {generateNotes} from "@semantic-release/release-notes-generator";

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

    it("renders release notes with the configured preset and installed writer", async () => {
        const generator = configuration.plugins.find((entry: unknown) => Array.isArray(entry) ? entry[0] === "@semantic-release/release-notes-generator" : entry === "@semantic-release/release-notes-generator");
        const notes = await generateNotes(Array.isArray(generator) ? generator[1] : {}, {
            cwd: fileURLToPath(new URL("../../", import.meta.url)),
            options: {repositoryUrl: "https://github.com/Kykyryky23/Keenetic-router-plugin.git"},
            commits: [
                {hash: "abcdef1234567890", message: "feat: add capability"},
                {hash: "1234567890abcdef", message: "fix(router)!: replace contract"},
            ],
            lastRelease: {version: "1.2.0", gitTag: "v1.2.0"},
            nextRelease: {version: "2.0.0", gitTag: "v2.0.0"},
            logger: {log() {}},
        });

        expect(notes).toContain("add capability");
        expect(notes).toContain("replace contract");
        expect(notes).toContain("BREAKING CHANGES");
        expect(notes).toContain("v1.2.0...v2.0.0");
    });
});
