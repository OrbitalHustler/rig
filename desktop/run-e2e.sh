#!/bin/sh
set -eu

# Full browser suites and deadline-sensitive reruns take turns across checkouts.
lock_suite() {
    runtime=${XDG_RUNTIME_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}}
    mkdir -p "$runtime"
    exec 9>>"$runtime/rig-e2e.lock"
    if ! flock -n 9; then
        echo "Waiting for another Rig browser suite to finish..." >&2
        flock 9
    fi
}

runner=$(dirname "$0")/run-e2e.mjs
case ${1:-desktop} in
    focus)
        case ${2:-} in
            desktop/control.test.mjs|desktop/pages-timing.test.mjs) lock_suite ;;
        esac
        shift
        exec node "$(dirname "$0")/run-one.mjs" "$@"
        ;;
    desktop)
        lock_suite
        exec node "$runner" desktop desktop/window.test.mjs desktop/diagnostics.test.mjs \
            desktop/incidents.test.mjs desktop/live-editor.test.mjs desktop/control-start.test.mjs \
            desktop/pages-*.test.mjs desktop/control.test.mjs
        ;;
    apps)
        lock_suite
        exec node "$runner" apps desktop/apps/*.test.mjs examples/apps/tests/*.test.mjs
        ;;
    *) echo "Expected desktop or apps" >&2; exit 2 ;;
esac
