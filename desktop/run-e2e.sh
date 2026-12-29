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

reports=$(mktemp -d)
trap 'rm -rf "$reports"' EXIT
status=0
run_batch() {
    batch=$1
    shift
    node --test --test-reporter=spec --test-reporter-destination=stdout \
        --test-reporter=./desktop/e2e-failures.mjs --test-reporter-destination="$reports/$batch" \
        "$@" || {
        status=$?
        # Continue after test failures, but honor interruption or a failed launch.
        if [ "$status" -ge 126 ]; then exit "$status"; fi
        if [ ! -s "$reports/$batch" ]; then
            echo "- $batch exited with status $status" > "$reports/$batch"
        fi
    }
}

run_batch parallel --test-concurrency="${RIG_DESKTOP_TEST_CONCURRENCY:-6}" "$@"
# Keep the control deadlines and transcript paint measurements free of contention.
run_batch serial --test-concurrency=1 desktop/control.test.mjs desktop/pages-timing.test.mjs

if [ "$status" -ne 0 ]; then
    echo "Desktop E2E failures:"
    cat "$reports/parallel" "$reports/serial"
fi
exit "$status"
