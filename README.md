# Rig

Use Linux, mise, rustup with the toolchain in [rust-toolchain.toml](rust-toolchain.toml), Node 26, npm and Git. Run `mise trust` after reviewing mise.toml, then `mise run setup` to install locked dependencies and set this clone's hooks path to .githooks.

- Run `mise run fmt` for changed and new Rust and frontend files. Review edits before staging. VS Code uses rust-analyzer and Biome on save with the project settings.
- Run `mise run test` for deterministic tests and `mise run check` for project-wide checks including local Markdown links. CI runs the same check.
- The hook checks staged whitespace, rustfmt, standalone Rust dbg! statements and Biome formatting and lint. Full Clippy and TypeScript checks run outside the hook.

## Run a disposable chat

Run `mise run dev` and open the printed loopback URL. The startup record includes the instance, temporary data and workspace paths, log, adapter PID and mode. Stop with Ctrl+C. Restart to reset. Use one trusted local machine and browser. Any local process able to set its own HTTP headers can control this instance.

The default simulator receives a temporary HOME and TMPDIR, a minimal PATH and its log path. Send `permission` to approve or deny a scratch file write. Send `hold`, click Cancel and create an empty file named `release` in the printed workspace to finish cancellation. For a crash during approval send `crash` and create `exit` there. Other text is echoed.

Set `RIG_PORT` for a specific port, `RIG_DATA` for an existing parent directory, `RIG_WORKSPACE` for an empty scratch directory retained after shutdown or `RIG_AGENT` for a trusted simulator executable. Defaults choose a free port and delete the instance directory, including logs, on shutdown. Environment isolation and Linux process groups do not sandbox arbitrary code or contain descendants that leave the group.

## Verify

Install Chromium with `node_modules/.bin/playwright install --with-deps chromium` or set `RIG_CHROMIUM` to a system Chromium executable. Run `mise run e2e`. For one scenario after `mise run build`, try `node_modules/.bin/playwright test -g "cancellation fences"`. Treat screenshots, logs and failure traces under artifacts as sensitive.

## Claude Code (explicit opt-in)

The lockfiles pin agent-client-protocol 0.10.2 and @agentclientprotocol/claude-agent-acp 0.117.1. With Claude Code credentials configured, run `mise run test-live` for a browser smoke test that can incur charges or `mise run build` then `target/debug/rig --live` for interactive use. Live mode inherits the caller's environment and provider profile. It can use credentials, run tools and modify files beyond the scratch directory. Check the host, workspace and advertised mode before sending a prompt.
