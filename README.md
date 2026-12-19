# Keenetic Router MCP Server

English | [Русский](README.ru.md) | [GitHub repository](https://github.com/Kykyryky23/Keenetic-router-plugin) | [Releases](https://github.com/Kykyryky23/Keenetic-router-plugin/releases)

**Keenetic-router-plugin** is a local Model Context Protocol (MCP) server and an agent skill for
Keenetic and Netcraze routers. Manage Wi-Fi, port forwarding, static IP routes, VPN routes and
domain-based routing (FQDN) through the router's native RCI API. Runs on your computer:
**no Entware, USB drive or extra software on the router**.

Works with MCP clients including Claude Code, Codex, Claude Desktop and Cursor.
Not affiliated with Keenetic or Netcraze. Licensed under **PolyForm Noncommercial 1.0.0**;
review [LICENSE](LICENSE) before using it in a commercial setting.

## Capabilities

| Task | Tools |
| --- | --- |
| Diagnose the network | Firmware, system, WAN, interfaces, devices, Wi-Fi clients |
| Inspect configuration | Routes, port forwarding, DHCP reservations, VPN interfaces |
| Back up the router | `backup_config` saves a local file; `export_config` returns the full configuration |
| Manage Wi-Fi | Set WPA-PSK password; enable/disable an access point |
| Manage forwarding | Add/remove a port-forwarding rule |
| Route selected traffic | Add/remove static routes; bind routes to existing VPN interfaces |
| Route domains through VPN | Create with `add_domain_route`, inspect with `get_domain_list`, edit with `update_domain_list` |
| Import route lists | `run_route_batch`: a restricted route DSL, never a shell script |

Example requests: “Show devices connected to my router”, “Preview routing these domains through
an existing VPN”, “Back up the configuration to a file”, “Show the planned route import”.

This server does not create VPN tunnels, install firmware or reset the router. VPN bindings here
are destination routes, not per-device connection policies. You can edit domain list membership.
Their route bindings can switch interfaces. SSH transport is not implemented.
Domain-group creation rejects names already present in the fresh snapshot inside the write queue,
including a second queued create with the same name; it never silently updates that group.

### Edit a domain list

Find the group name with `list_route_bindings`. Call `get_domain_list` with that name.
Copy its `name` and ordered `expectedDomains` into `update_domain_list` and specify
`add`, `remove` or both. Preview with `dryRun: true` and obtain consent for both steps.
The preview uses the supplied list offline. A confirmed edit checks it against running-config.
Only simple include lists with ASCII domain names (including punycode) or IPv4 addresses
are supported. Duplicate, stale or empty results and exclusions are rejected.

The change affects every binding of the group. A nonempty list is cleared and refilled
in separate requests, with a backup and verification at each step. Traffic can bypass
the route during the gap. A failure may leave the list empty. Inspect the group and the
original `backupPath` before recovery. Never retry blindly. Writes are mock-tested only.

### Switch existing routes

Use `list_route_bindings` and copy complete rows into `switch_routes.routes`. Choose 1–64 IPv4
rows or a single DNS binding from one source interface and set `target` to an existing interface
ID. Only simple main-table rules are supported. Preview with `dryRun: true`, then confirm separately.
Indexed edits preserve labels and auto without deleting routes or rewriting domain lists.
Read compatibility was checked on 5.2.2. Writes and recovery have only been mock-tested.

An array edit is not atomic. With explicit permission, `rollbackOnPartial: true` authorizes
one extra backed-up request to reverse an exactly identified subset. Stale indexes or other
configuration changes can prevent reversal. Check the rollback result and re-read after partial
or unknown outcomes. Never retry blindly. Legacy route file imports have no automatic rollback.

## Install from source

Source development/build requires Node.js 24 and LAN access to the router's HTTP RCI interface.
The built server declares Node.js 20+ support; local release checks currently run on Node.js 24.

```sh
git clone https://github.com/Kykyryky23/Keenetic-router-plugin.git
cd Keenetic-router-plugin
npm ci
npm run build
```

Copy `.env.example` to `.env` and set `ROUTER_HOST`, `ROUTER_PORT`, `ROUTER_LOGIN` and
`ROUTER_PASSWORD`. Start with `READ_ONLY=true`. Use a dedicated router account where possible;
some firmware/Wi-Fi operations require the main admin account.

Register the server using an absolute path:

```json
{
  "mcpServers": {
    "keenetic": {
      "command": "node",
      "args": ["/absolute/path/Keenetic-router-plugin/dist/index.js", "--read-only"],
      "env": {
        "ROUTER_HOST": "192.168.1.1",
        "ROUTER_LOGIN": "your-service-account",
        "ROUTER_PASSWORD": "your-router-password"
      }
    }
  }
}
```

On Windows, use an absolute Windows path with escaped backslashes or forward slashes.
Environment variables take precedence over `.env` next to the installed project.
For the Claude Code plugin with the bundled skill, build first, then run
`claude --plugin-dir /absolute/path/Keenetic-router-plugin`.

## GitHub Releases and MCP Registry

**An npm account is not required.** `npm run build:mcpb` creates a self-contained MCPB
bundle with runtime dependencies, SHA-256 checksum and `artifacts/server.json` pointing
to the matching GitHub Release. Compatible desktop clients can install the `.mcpb` file;
other clients can extract it and run `node /absolute/path/dist/index.js --read-only`.
Only Node.js is needed; users do not need to install dependencies after extraction.

The release workflow attaches the bundle, checksum and registry metadata to new GitHub
Releases. The maintainer then registers `artifacts/server.json` with the official MCP Registry
using GitHub authentication. See [publishing steps](docs/publishing.md).
Local builds are not proof that a release or registry entry has been published.

## Optional npm distribution

Prepared npm package name: `keenetic-router-plugin`. MCP Registry identity:
`io.github.Kykyryky23/keenetic-router-plugin`. npm publication is optional and separate
from the GitHub Releases distribution described above.

After npm publication, the equivalent MCP configuration uses the same environment variables and:

```json
{"command": "npx", "args": ["-y", "keenetic-router-plugin", "--read-only"]}
```

Windows clients that cannot resolve `npx` may need `npx.cmd`. Pin a published version for repeatability.

## Safety and recovery

- `--read-only` or `READ_ONLY=true` omits all mutation tools. The transport also rejects writes.
  Configuration export and local backups remain available.
- Writes require model-supplied `confirm: true`; `dryRun: true` previews the payload without
  contacting the router. These flags are not independent proof of human consent.
- Before **every** mutation, a nonempty running configuration must be saved successfully.
  Default: `~/.keenetic-router-plugin/backups`; override with `BACKUP_DIR` outside the project.
  Backups contain secrets. POSIX files/directories are created with mode 0600/0700;
  on Windows, restrict the directory ACL to your account.
  On POSIX, the file and containing directory ancestry are fsynced before a write is allowed;
  unsupported/denied directory sync blocks the mutation. On Windows, Node flushes file contents
  before rename but cannot fsync directory entries: crash/power-loss durability of the name is
  not guaranteed. Backups protect ordinary operation failures on both platforms, with this limit.
- Nested RCI errors are checked even on HTTP 200. Configuration is read back after mutation.
  `applied`: supported configuration checks matched. `partial`: a failed/unconfirmed operation
  changed configuration. `unknown`: outcome cannot be established. `error`: unconfirmed change,
  snapshot unchanged. This verifies configuration, not end-to-end traffic.
- Batches stop on the first non-applied result; remaining commands are `skipped`.
  Writes are not retried after network or verification errors.
- MCP annotations account for local effects: `backup_config` creates a file, and router mutations
  are conservatively marked as potentially destructive. Router read-only mode still allows local
  backups; the `ALLOW_DESTRUCTIVE` server gate remains specific to reboot.
- Results include the backup path. To recover, connect over LAN, inspect the backup, and use
  the router web UI's configuration/system-files upload workflow. Restoring replaces configuration
  and may interrupt access. No automatic full-router restore is attempted.
- Running changes are not automatically saved as startup configuration. Review/save in the UI.
  Reboot additionally requires `ALLOW_DESTRUCTIVE=true`; its completion cannot be confirmed by
  configuration read-back and is reported as uncertain.

An unfamiliar CLI format or an encoded Wi-Fi PSK may prevent verification. Do not retry an
`unknown` result automatically. The audit log records outcomes and masks password/PSK arguments.
`export_config` intentionally returns secrets; prefer `backup_config` for recovery files.
Router responses supplied to an AI client may be processed by that client's model provider.
See [SECURITY.md](SECURITY.md).

## Compatibility and checks

Existing RCI payloads were tested during development on a Keenetic Hero 4G+, KeeneticOS 5.0.12.
The new backup/read-back safety flow is tested with mocked transports; live write verification
on other firmware is not claimed. Newer login protocols may require additional support.
Netcraze compatibility is based on the shared API, not separate hardware verification.

```sh
npm test               # unit tests, no router
npm run build
npm run check:package  # package allowlist and metadata consistency
npm run smoke         # live read-only check, uses your router credentials
```

The [keenetic-fundamentals skill](skills/keenetic-fundamentals/SKILL.md) documents RCI
authentication, command discovery and operational precautions.
