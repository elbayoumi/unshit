# unshit Claude Code plugin

Live AI guardrail and read-only MCP server for Claude Code, shipped as a plugin
separate from the npm package.

## Requirements

- Node.js >= 22.
- No global `npm install` is required; the plugin bundles its own `typescript`.

## Install

Marketplace install works only after the first release that includes the plugin
has been promoted. Until then, build it locally:

```text
node scripts/build-plugin.mjs
claude --plugin-dir dist/plugin
```

Once promoted:

```text
claude plugin marketplace add elbayoumi/unshit
claude plugin install unshit@unshit
```

## Migration from `unshit init`

If you previously ran `unshit init`, your project may contain an unshit
`PreToolUse` hook in `.claude/settings.json`. That hook is separate from the
plugin hook; with both installed, both run and share loop-breaker state. Either
remove the old entry, or keep it and disable the plugin. Use
`unshit init --no-hook` afterwards to avoid reinstalling the project hook.

## Trust

Repo-configured scan plugins do not run from the plugin hook.
