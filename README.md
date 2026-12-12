# Rig

Use Linux, mise, rustup with the toolchain in [rust-toolchain.toml](rust-toolchain.toml), Node 26, npm and Git. Run `mise trust` after reviewing mise.toml, then `mise run setup` to install locked dependencies and set this clone's hooks path to .githooks.

- Run `mise run fmt` for changed and new Rust and frontend files. Review edits before staging. VS Code uses rust-analyzer and Biome on save with the project settings.
- Run `mise run test` for deterministic tests and `mise run check` for project-wide checks including local Markdown links. CI runs the same check.
- The hook checks staged whitespace, rustfmt, standalone Rust dbg! statements and Biome formatting and lint. Full Clippy and TypeScript checks run outside the hook.
