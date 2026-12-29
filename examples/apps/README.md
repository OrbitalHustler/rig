# Example apps

[Counter](counter/rig.json) exercises the same edit and recovery protocol as Kanban. The [static checklist](static/rig.json) has no backend. The [Kanban snapshot](kanban/rig.json) is a fixture for offline Rig tests. Build real Kanban releases from the independent Kanban repository with its own pins, builder and version tags.

## Build and install

See [Local applications](../../docs/APPLICATIONS.md) for the trust boundary and desktop steps. Run from the Rig checkout root with `RIG_PROFILE_DIR` set to the absolute path of a running disposable profile. Use the matching CLI. Keep the versioned interpreter path stable, including for rollback. Set up each new runtime once.

```sh
runtime="$HOME/.local/share/counter/runtimes/1.0.0"
uv venv --python 3.12 "$runtime"
uv pip sync --python "$runtime/bin/python" examples/apps/requirements.txt
uv pip check --python "$runtime/bin/python"
output=$(mktemp -d)
"$runtime/bin/python" examples/apps/build.py examples/apps/counter "$output/counter"
rig app install "$output/counter" --profile "${RIG_PROFILE_DIR:?Set a test profile}"
rig app install "$PWD/examples/apps/static" --profile "$RIG_PROFILE_DIR"
```

The output includes an absolute interpreter command. Launch uses no package manager or download. Review the code and command before approval. The runtime is external to the profile. Keep its Python installation and recreate the environment at the recorded path if needed.

## Verify a Kanban checkout

After setting up Rig's app test dependencies, point the browser tests at a trusted independent source. They build it with its own recipe. Omit `RIG_KANBAN_SOURCE` for the local fixture. The fixture's shared client, server and styles are copied from Counter by `node examples/apps/sync.mjs`. That command never changes the independent repository.

```sh
PATH="$PWD/.rig/venv/bin:$PATH" RIG_KANBAN_SOURCE=/absolute/path/to/kanban \
  node --test --test-concurrency=1 examples/apps/tests/*.test.mjs
```
