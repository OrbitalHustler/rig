# The CLI supplies only hex digests and a validated profile UUID.
set -eu
umask 077
case "$(uname -sm)" in
    "Linux x86_64") build=$x86 ;;
    "Linux aarch64") build=$arm ;;
    *) echo "Unsupported Rig platform" >&2; exit 1 ;;
esac
root="$HOME/.local/share/rig-server"
if [ "$expected" != - ]; then
    test "$(cat "$root/profile/.control/relay-id")" = "$expected" || {
        echo "Rig profile identity changed" >&2
        exit 1
    }
fi
if [ "$action" = status ]; then
    exec "$root/current/target/debug/rig" server-status "$expected" "$build"
fi
mkdir -p "$root"
cd "$root"
if [ ! -d "$build" ]; then
    tmp=$(mktemp -d "$root/.upload.XXXXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    printf '%s\n' "$build"
    cat > "$tmp/archive"
    printf '%s  %s\n' "$build" "$tmp/archive" | sha256sum --check --status
    mkdir "$tmp/tree"
    tar -xzf "$tmp/archive" -C "$tmp/tree" target/debug/rig target/debug/rig-core
    "$tmp/tree/target/debug/rig-core" schema >/dev/null
    mv -T "$tmp/tree" "$build" || test -d "$build"
else
    echo present
fi
if [ -f activating ] || [ "$(readlink current || :)" != "$root/$build" ] || ! systemctl --user is-active --quiet rig-headless.service; then
    systemd-run --user --wait --collect --quiet "$root/$build/target/debug/rig" server-activate "$expected" "$build"
fi
