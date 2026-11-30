# Team Profiles

OpenCode V2 **terminal (CLI/TUI)** plugin for creating, editing, renaming, deleting and activating model/reasoning profiles for `orchestrator`, `builder`, `judge` and `explore`, plus `designer` when present in a profile. It also supports a separate Slim roster. `/subagents` displays agent purposes and configured models; `/team` opens the saved profiles; `/memory` browses recent Engram observations. `/team` replaces the former `/sdd` command.

> This plugin runs in the **OpenCode terminal (CLI/TUI)**. The native Rune app version is a separate project: [opencode-rune-team-profiles](https://github.com/Thiago-P05/opencode-rune-team-profiles).

## Getting started

This plugin manages **model profiles**; it does not create agents. Activation requires the agent files to exist.

1. **Create the agents.** Copy `agent/*.md` from [opencode-agent-definitions](https://github.com/Thiago-P05/opencode-agent-definitions) into `~/.config/opencode/agent/`. The native `build`, `plan`, `explore` and `general` agents exist without any file.
2. **Install this plugin.** Clone it and add the folder to `plugins` in `~/.config/opencode/cli.json` (see Install below).
3. **Open `/team`** in a new terminal client and create or activate a profile.

Without step 1, `/team` opens but there is no `orchestrator`, `builder` or `judge` to assign models to: the plugin reports the missing agent instead of inventing it.

For the native Rune app, use [opencode-rune-team-profiles](https://github.com/Thiago-P05/opencode-rune-team-profiles): same profiles, native dialog, view/create/edit only.

## Screenshots

| Team | Profile |
|---|---|
| ![Saved profiles and create action](docs/images/team-list.png) | ![Profile agents, models and variants](docs/images/profile-detail.png) |

## Install

Requires OpenCode V2 (plugin API 2.0.26) and Node.js 22+ for setup/tests. This package is not published to npm.

```sh
git clone https://github.com/Thiago-P05/opencode-team-profiles.git
cd opencode-team-profiles
npm ci --ignore-scripts --omit=optional
npm test
```

Merge the CLI-only plugin into global `~/.config/opencode/cli.json` (or your `XDG_CONFIG_HOME` equivalent), preserving existing settings:

```json
{ "plugins": ["/absolute/path/opencode-team-profiles"] }
```

OpenTUI/Solid peers come from the OpenCode CLI host; optional peers are omitted for headless checks. Start a new interface; use `/team`, `/subagents` or `/memory`. Remove the plugin entry to disable.

## Requirements and side effects

**Back up configuration before activating a profile.** Activation writes global `~/.config/opencode/opencode.jsonc` and the existing `agent/orchestrator.md`, `agent/builder.md`, `agent/judge.md` files; profiles with `designer` also require and update `agent/designer.md`. Those files and all four core catalog agents must already exist. In JSONC, activation sets the existing string `default_agent` to `orchestrator` and updates the `explore` model and effort. It leaves the native `build` and `plan` modes and other settings untouched, and ignores `build`, `plan` and `planner` entries in older profiles. New profiles include `designer` when it appears in the catalog; changing its model or effort is filtered by catalog variants. Activation requires existing agent files and does not scaffold them. On write failure it attempts rollback, but a failed restore can prevent later restores. Rollback is not a substitute for backups. Slim templates and their setup limitations are described in [oh-my-opencode-slim/README.md](oh-my-opencode-slim/README.md).

Activation holds an exclusive `.team-activation.lock` directory inside the profiles directory; it blocks overlapping activations by this plugin, not external writers. After an abrupt interruption a stale lock may remain: verify that no activation is running before removing the empty lock directory. Configuration changes are watched by OpenCode; `/reload` can force a reload.

When opened in a session, `/team` binds to that session even if the user changes tabs while a dialog is open. After applying global defaults it attempts to persist the chosen agent and model for subsequent turns in the bound session, without interrupting running work or refreshing loaded message history. If a later API or refresh step fails, the defaults may already have changed and the session selection may be partial; the error reports this and does not roll the selection back. From the home screen only global defaults are changed. Hosts missing the session selection API fail before writing.

Profiles can be renamed and deleted from their menu, and the profile list supports a double Ctrl+D confirmation. Rename uses hard links and therefore requires filesystem support. **Coordinate all profile and configuration changes with other writers and keep backups.** The existence check before creation does not make the subsequent write exclusive. A concurrent replacement can be overwritten by creation/editing, or deleted by rename/delete after confirmation; the activation lock covers only cooperating plugin activations. Activation and rollback can also overwrite external changes, and a partial operation may need manual recovery.

Profiles are saved in `~/.config/opencode/full-chatgipiti-profiles/` (legacy directory/UI identifiers retained for compatibility). The implementation does not redirect these paths using `XDG_CONFIG_HOME`; do not use activation with a different global config layout. Restart/reload OpenCode normally after activation; model variants must be supported by your provider. Local CLI paths refer to the local filesystem even when connected to a remote server.

The `/team` menu marks the profile currently applied as `ACTIVO · <name>`. The marker is computed, never stored in a state file: for each saved profile the plugin reads `opencode.jsonc` and the markdown agents of its roster and compares them with what activating that profile would rewrite. A hand-edited config, a missing agent file or an invalid profile only means "not active"; the comparison never writes and never blocks the menu. If several profiles match, all of them are marked, and the dialog title reports `Activo:`, `Activos:` or `Sin perfil activo`.

The `/memory` command lists up to 50 recent Engram observations; it is no longer part of `/team`. The project name comes from `.engram/config.json` when present, otherwise from the current directory name. The local tunnel is `127.0.0.1:17437 → 7437` on the VPS and must match the private `~/.config/engram/client.json` (`mode: remote`, `port: 17437`); `ENGRAM_PORT` overrides the local port, and a mismatched value fails with an explicit error instead of falling back to another port. When nothing answers yet, the plugin starts `python ~/.config/engram/run.py serve` detached, which requires working SSH access to the VPS, and it does not stop that service afterwards. Opening memories may reveal sensitive retained content on screen; this plugin does not redact, delete or control Engram retention. No quota/account credentials are read.

## Checks and credits

The portable tests use fixtures/mocks and isolated temporary filesystems; they do not certify terminal rendering, physical keyboard delivery, live activation or concurrent external writers.

Related project reviewed: [j0k3r-dev-rgl/sdd-engram-plugin](https://github.com/j0k3r-dev-rgl/sdd-engram-plugin), MIT. Similar profile/memory functionality is not proof of copied code; see [NOTICE](NOTICE) for the review scope and preserved upstream notice.

MIT — [LICENSE](LICENSE). [V2 CLI plugins](https://opencode.ai/v2/docs/cli/plugins) · [Repository](https://github.com/Thiago-P05/opencode-team-profiles).
