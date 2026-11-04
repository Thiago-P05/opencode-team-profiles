# SDD-Profiles

OpenCode V2 CLI plugin for creating, editing, renaming, deleting and activating model/reasoning profiles for `orchestrator`, `builder`, `judge`, `build` and `explore`, plus `designer` when present in a profile. It also supports a separate Slim roster. `/subagents` displays agent purposes and configured models; `/team` opens profiles and the Engram memory browser. `/team` replaces the former `/sdd` command.

## Screenshots

![SDD profile selection](docs/images/sdd-profile-1.png)

![SDD profile model configuration](docs/images/sdd-profile-2.png)

## Install

Requires OpenCode V2 (plugin API 2.0.26) and Node.js 22+ for setup/tests. This package is not published to npm.

```sh
git clone https://github.com/Thiago-P05/SDD-Profiles.git
cd SDD-Profiles
npm ci --ignore-scripts --omit=optional
npm test
```

Merge the CLI-only plugin into global `~/.config/opencode/cli.json` (or your `XDG_CONFIG_HOME` equivalent), preserving existing settings:

```json
{ "plugins": ["/absolute/path/SDD-Profiles"] }
```

OpenTUI/Solid peers come from the OpenCode CLI host; optional peers are omitted for headless checks. Start a new interface; use `/team` or `/subagents`. Remove the plugin entry to disable.

## Requirements and side effects

**Back up configuration before activating a profile.** Activation writes global `~/.config/opencode/opencode.jsonc` and the existing `agent/orchestrator.md`, `agent/builder.md`, `agent/judge.md` files; profiles with `designer` also require and update `agent/designer.md`. Those files and all five core catalog agents must already exist. The JSONC must already contain a string `default_agent`: activation changes it to `orchestrator` as well as updating the built-in models. New profiles include `designer` when it appears in the catalog; changing its model or effort is filtered by catalog variants. Activation requires existing agent files and does not scaffold them. On write failure it attempts rollback, but a failed restore can prevent later restores. Rollback is not a substitute for backups. Slim templates and their setup limitations are described in [oh-my-opencode-slim/README.md](oh-my-opencode-slim/README.md).

Activation holds an exclusive `.team-activation.lock` directory inside the profiles directory; it blocks overlapping activations by this plugin, not external writers. After an abrupt interruption a stale lock may remain: verify that no activation is running before removing the empty lock directory. Configuration changes are watched by OpenCode; `/reload` can force a reload.

When opened in a session, `/team` binds to that session even if the user changes tabs while a dialog is open. After applying global defaults it attempts to persist the chosen agent and model for subsequent turns in the bound session, without interrupting running work or refreshing loaded message history. If a later API or refresh step fails, the defaults may already have changed and the session selection may be partial; the error reports this and does not roll the selection back. From the home screen only global defaults are changed. Hosts missing the session selection API fail before writing.

Profiles can be renamed and deleted from their menu, and the profile list supports a double Ctrl+D confirmation. Rename uses hard links and therefore requires filesystem support. **Coordinate all profile and configuration changes with other writers and keep backups.** The existence check before creation does not make the subsequent write exclusive. A concurrent replacement can be overwritten by creation/editing, or deleted by rename/delete after confirmation; the activation lock covers only cooperating plugin activations. Activation and rollback can also overwrite external changes, and a partial operation may need manual recovery.

Profiles are saved in `~/.config/opencode/full-chatgipiti-profiles/` (legacy directory/UI identifiers retained for compatibility). The implementation does not redirect these paths using `XDG_CONFIG_HOME`; do not use activation with a different global config layout. Restart/reload OpenCode normally after activation; model variants must be supported by your provider. Local CLI paths refer to the local filesystem even when connected to a remote server.

The optional memory browser reads `.engram/config.json` project name or the current directory name, and fetches up to 50 recent observations from `127.0.0.1:${ENGRAM_PORT:-7437}`. If unavailable it attempts to start an installed `engram serve` process detached. It does not stop that service. Opening memories may reveal sensitive retained content on screen; this plugin does not redact, delete or control Engram retention. No quota/account credentials are read.

## Checks and credits

The portable tests use fixtures/mocks and isolated temporary filesystems; they do not certify terminal rendering, physical keyboard delivery, live activation or concurrent external writers.

Related project reviewed: [j0k3r-dev-rgl/sdd-engram-plugin](https://github.com/j0k3r-dev-rgl/sdd-engram-plugin), MIT. Similar profile/memory functionality is not proof of copied code; see [NOTICE](NOTICE) for the review scope and preserved upstream notice.

MIT — [LICENSE](LICENSE). [V2 CLI plugins](https://opencode.ai/v2/docs/cli/plugins) · [Repository](https://github.com/Thiago-P05/SDD-Profiles).
