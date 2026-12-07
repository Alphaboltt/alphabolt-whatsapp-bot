# plugins/

Installed Stage 4 plugins live here — one `.js` file per plugin, named
`<name>.js`.

Do not add files here by hand. Plugins are installed by the owner with
`-install <url> [name]` and removed with `-remove <name>`. Each file's
SHA-256 checksum is recorded in the `Plugins` MongoDB collection at install
time and verified on every load; a file that changed since install is
refused until it is reinstalled.

This folder is gitignored: installed plugins are runtime state, not source
code. See `PLUGIN-SYSTEM.md` in the repo root for the full design.
