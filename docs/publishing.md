# Publishing and discovery

Repository: https://github.com/Kykyryky23/Keenetic-router-plugin

Package: `keenetic-router-plugin`. MCP identity: `io.github.Kykyryky23/keenetic-router-plugin`.

## Local release checks

Run `npm ci`, `npm test`, `npm run build`, `npm run check:package`.
The release tests exercise both version analysis and release-note rendering with the configured
preset. Keep `conventional-changelog-conventionalcommits` at the compatible pinned version:
release-notes-generator 14 uses writer 8, whereas preset 10 requires writer 9.
Versions are assigned by the existing semantic-release workflow. `scripts/sync-version.mjs`
synchronizes plugin and registry metadata with `package.json`. Do not bump versions by hand.
Retain the Noncommercial license unless the owner explicitly decides otherwise.
`npm pack --dry-run` must include no credentials, logs or router backups.

## GitHub search

Suggested About description:

> Keenetic/Netcraze router MCP server: Wi-Fi, VPN/domain routes, backups, verified writes and read-only mode. No Entware.

Topics: `keenetic`, `netcraze`, `mcp`, `mcp-server`, `model-context-protocol`, `router`, `rci`,
`ndms`, `vpn`, `wifi`, `network-automation`, `claude-code`, `codex`.
Set the project website to the README. Push/merge the reviewed branch so crawlers can see
the English README and linked Russian instructions. Indexing and recommendations are not guaranteed.

## Recommended: GitHub Releases, no npm account

Run `npm run build:mcpb`. This produces `artifacts/keenetic-router-plugin.mcpb`,
`artifacts/SHA256SUMS` and `artifacts/server.json` containing the exact asset URL and checksum.
Runtime dependencies are bundled; development dependencies and working-tree secrets are excluded.
The existing semantic-release workflow builds these assets after assigning a new version and
attaches them to its GitHub Release. Verify that the release and all three assets are public.
Do not upload an old build under a new version: the embedded version, URL and checksum must agree.

Easiest registration after merging this workflow: in GitHub Actions open **Publish MCP Registry**,
choose **Run workflow** on `master`, and enter the existing release tag. The workflow downloads
that release's assets, checks the exact URL/version/checksum and uses GitHub OIDC for the registry.
No npm account, npm token or separate interactive registry login is required.
This is manual: a normal push does not publish to the registry.

Alternatively install the official `mcp-publisher` for your OS and authenticate as the GitHub namespace owner:

```sh
mcp-publisher login github
mcp-publisher validate artifacts/server.json
mcp-publisher publish artifacts/server.json
```

For publication from another computer, download the `server.json` from that exact GitHub Release
and pass its path as the positional argument. The root `server.json` is base metadata; the build adds the
installable MCPB package and its real checksum to `artifacts/server.json`.

Verify the listing through
`https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Kykyryky23/keenetic-router-plugin`.
Only after success should README claim a published listing or show publication badges.
GitHub authentication is needed for namespace ownership; no npm account or npm publication is needed.

## Optional: npm publication

Check `npm view keenetic-router-plugin` before publishing. E404 means no public package was found,
not a name reservation. If the name is owned by someone else, choose an owned name and update
all metadata consistently. GitHub and npm account names need not match.

```sh
npm login
npm whoami
npm publish --access public
npm view keenetic-router-plugin version mcpName repository
```

Publication is a separate external step. The existing semantic-release workflow deliberately
retains `npmPublish: false`: merging does not silently start npm publication. For later releases,
configure an npm trusted publisher for a reviewed GitHub Actions workflow instead of storing
a long-lived token.

To list an npm distribution instead of MCPB, add a package entry with `registryType: npm`,
the actual package name/version and `transport: {type: stdio}` to registry metadata.
The exact npm version must already exist and its `mcpName` must match the registry name.

Official references:
- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx
- https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/official-registry-requirements.md
- https://docs.npmjs.com/trusted-publishers/
