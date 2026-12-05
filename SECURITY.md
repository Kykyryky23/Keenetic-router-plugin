# Security

Do not publish router passwords, `.env`, audit logs or configuration backups in issues.
Use GitHub private vulnerability reporting if enabled on this repository; otherwise contact
the maintainer privately before sharing sensitive details.

Start in read-only mode and keep RCI on the trusted LAN. Do not expose this server or the
router's admin interface to the internet. Credentials currently use environment variables
or local `.env`, not an operating-system keychain.

Backups contain plaintext or reversibly encoded secrets. Store outside the repository,
restrict OS permissions, and manage retention manually. On Windows, POSIX file modes do not
replace a restricted ACL. Never attach backups to public bug reports.

`confirm: true` is a model-provided argument, not independent user approval. Read-only mode
and the destructive-operation gate are server-side controls. Configuration read-back confirms
supported syntax, not end-to-end network connectivity.
