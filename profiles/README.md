# Team profiles

Example `/team` profiles. Copy the JSON files you want into
`~/.config/opencode/full-chatgipiti-profiles/` and run `/team` to activate one.

Each file maps a roster of agents to a model and, optionally, a variant:

- `FAST.json` — low-latency roster.
- `Full-Codex.json` — Codex-only roster.
- `Opencode-GO.json` — mixed roster including `designer`.
- `OH-MY-OPENCODE-SLIM.json` — the `oh-my-opencode-slim` team.

Models must exist in your OpenCode provider catalog; edit the values to match
your own providers. These files contain no credentials.
