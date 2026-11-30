# Agent installation and safety

This repository is the **terminal (CLI/TUI)** profile manager for OpenCode V2. It does not create agents: activation requires the agent files to exist.

- Ask for explicit permission before installing or changing an existing setup. Do not delete profiles, edit `opencode.jsonc`, or replace an existing plugin folder as a side effect of installation or tests.
- Agents first: copy `agent/*.md` from [opencode-agent-definitions](https://github.com/Thiago-P05/opencode-agent-definitions) into `~/.config/opencode/agent/`. Native `build`, `plan`, `explore` and `general` need no file.
- Then install this plugin: clone the repository and add its absolute path to `plugins` in `~/.config/opencode/cli.json`. Do not edit `opencode.json` for a CLI-only plugin.
- Requirements: Node 22 or newer and an OpenCode V2 host that provides `@opencode/plugin` 2.0.26.
- Verify with `npm test` (or `node --test`). Tests use mocks and isolated temporary filesystems; they never touch the user's profiles.
- The user opens `/team` in a new terminal client. Creating or activating a profile writes `opencode.jsonc` and the agent frontmatter: back up first and never activate on the user's behalf without asking.
- No secrets, tokens, personal paths, profiles or logs belong in this repository or in a commit.
- Report the exact commands and results you ran, and stop when a requirement is missing instead of inventing a path or a setting.
