#!/bin/sh
set -eu

set -- desktop/window.test.mjs desktop/diagnostics.test.mjs \
    desktop/incidents.test.mjs desktop/live-editor.test.mjs
for file in desktop/pages-*.test.mjs; do
    case "$file" in
        desktop/pages-timing.test.mjs) ;;
        *) set -- "$@" "$file" ;;
    esac
done

node --test --test-concurrency="${RIG_DESKTOP_TEST_CONCURRENCY:-6}" "$@"
# Keep the control deadlines and transcript paint measurements free of contention.
node --test --test-concurrency=1 desktop/control.test.mjs desktop/pages-timing.test.mjs
