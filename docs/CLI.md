# Talk to an existing Codex conversation

Run `cargo build --locked` at the repository root. Use a second terminal while desktop is open. Set `profile` to the existing desktop profile directory containing `pages.sqlite`. For the ordinary development desktop this is `$PWD/.rig/desktop`. If you launched with `RIG_PROFILE`, use that directory. Each command requires an explicit profile.

```sh
rig=./target/debug/rig
profile="$PWD/.rig/desktop"
"$rig" conversation list --profile "$profile"
```

Pick the Rig UUID in `id` from the page you want. The display number and native Codex thread UUID cannot select a conversation.

```sh
id='paste-the-rig-uuid-here'
"$rig" conversation status "$id" --profile "$profile"
"$rig" conversation read "$id" --profile "$profile"
```

Sending can start real work with the thread's existing permissions. Use one fresh UUID per intentional message and keep it before sending. The command reads up to 64 KiB of nonblank UTF-8 from stdin through EOF, preserving newlines.

```sh
client=$(cat /proc/sys/kernel/random/uuid)
printf 'Keep this client ID %s\n' "$client"
printf '%s' 'Which tests passed?' |
  "$rig" conversation send "$id" --profile "$profile" --client-id "$client"
```

## Interpret the JSON

Each invocation writes one JSON object on stdout. Exit 0 means the requested snapshot or queue receipt was obtained. Exit 1 returns an `error` and no queue add was attempted. Exit 2 indicates uncertainty or output failure. **If the receipt is missing, do not resend automatically.** Codex can run the same client ID multiple times. A killed command or broken pipe can leave no usable output.

- `list` reads committed local associations on active pages, including the saved title, page ID and conversation number. It works with the daemon down. It makes no claim about reachability.
- `status` returns the verified `threadId`, native `status` and pending `queue` entries with `queueId` and `clientId`. A busy thread can accept more work. A saved `notLoaded` thread stays asleep.
- `send` attempts one queue add on an idle or active thread. A matching receipt gives `delivery: "queued"` and a `queueId`. A lost, failed or mismatched add response gives `delivery: "uncertain"`. Both include `id`, `threadId` and `clientId`. Rig never starts a daemon, resumes, replaces, interrupts or steers the thread.
- `read` returns turns with their IDs, native status and ordered user and assistant messages. It projects text only and skips tools, reasoning and attachments. A matching user `clientId` shows the input in thread history. It cannot prove model receipt. A turn has `answered: true` only when completed with one user message and a last assistant message carrying nonblank `final_answer` text. Unphased replies remain visible. Inspect the messages when several inputs share a turn.

After uncertainty, check both `status` and `read` for every occurrence of the saved client ID. These are separate observations. A moving queue can change across pages and absence is inconclusive. Treat history and saved titles as private, untrusted content.

## Limits and offline verification

Linux only. Targeted operations verify the managed page directory, default shared daemon under `$HOME/.codex`, original root thread and saved rollout. The Codex home scopes identity. Accounts within it can change. Rig releases SQLite before contacting Codex. A page deletion or thread unload can race the final send. An add accepted during unload may wait for a future native resume.

The queue API is experimental. A failed queue read, over 64 pages of 50 entries, or a history response exceeding the adapter's 4 MiB message limit returns an error. Use the native client for larger histories.

From a checkout with installed npm dependencies, run these commands with Linux user namespaces, bubblewrap, Python 3, system Node with SQLite and the standalone Codex package behind `~/.local/bin/codex`.

```sh
cargo build --locked
mise run desktop-build
python3 desktop/cli/offline.py
```

The [scenario](../desktop/cli/offline.mjs) runs headless Electron, the CLI, a private managed Codex daemon and a simulated Responses server in an isolated network and temporary home. It checks contention, identity, delivery and recovery. Tested with Codex 0.177.3. No live account is needed.
