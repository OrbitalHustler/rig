# Conversations

With [SeeBridge](contract.ts), the desktop opens Conversations on cold start and keeps page tabs. [Inbox](Inbox.tsx) stays mounted as you visit All, a chat or a page. Back returns to the dashboard. Open a Codex row through All by matching its Rig number to the bound conversation UUID. Claude opens in the terminal. All keeps the put-away fold and offers Undo there while Core supplies the receipt. The chat journal shows See events above bookkeeping entries.

[See](see.ts) subscribes before reading, combines notifications during a read into one follow-up, and keeps the last rows on failure. An unavailable read retries after two seconds. Reconnect replaces the subscription. Only Core decides the result of Done and Undo. Even a lost reply triggers a read, never an automatic second click.

## Switchover

Ship both renderer commits together after the watching release. Keep All, page panels, pending launches, chat and journal. Retire the separate two-second activity sampler, its expiry and visibility handlers and its Working, Idle and Unloaded labels. The same snapshot supplies all labels by number. A checked quiet conversation is Idle. Without a bridge, the dashboard is absent and the panels show Unavailable.

The pilot retires the matching preload and main activity IPC, child process and Core activity command and daemon reader at switchover. Health checks stay.

## Preview

Open `/dashboard/` with the desktop Vite root. Only the preview imports examples. The Electron suite installs an invented bridge in a disposable checkout.

## Screen

Dashboard takes one snapshot and callbacks. One grouping pass feeds the sticky section and top-node headings, team cards and the For you shortcuts. Group each team once by its highest priority visible section (Your turn, Interrupted, Working, Asleep), then by its root’s exact set of top nodes in tree order. Oldest attention first, otherwise newest first. Done recently is a flat list. A team member with a missing or Done parent starts its own visible branch. Counts measure conversations, including deep members.

Each team shows its root and four indented members plus anyone needing attention and their ancestors. Reveal the rest in place. Keep name, age and linked nodes on the left. Move the age below before shortening a name. Omit nodes shared with the immediate pilot. Show the reason and any goal limitation together on the right. Use a badge and a tip for state, an exact local timestamp on hover or focus, and the same row for workers. For you scrolls and focuses the named row. Name and node links open the target. The preview uses a dismissible detail view so every link works. Narrow windows stack the columns and fold the shortcuts. Keep scroll position and focus through live updates. Test both stationary neighbours and deliberate regrouping.

## What Core sends

Pass a null snapshot while opening. Core fills `Dashboard` using the [shared projection](../../rules/README.md#dashboard). Counts include quiet Codex chats. Show last known rows with their watch warning, name failures without rows separately and keep Claude outside the counts. On disconnect pass `connected=false` until the fresh read. Keep the dashboard mounted behind the active panel so returning preserves focus and scroll.

Actions echo the displayed ID, turn, history ID and action. Refresh on refusal or lost reply and never replay. The screen waits for replacement rows. The preview supplies the response in memory. Try `?scene=opening`, `checking`, `failed`, `settled`, `terminal`, `see`, `disconnected`, `write-error`, `lost-reply` or `stale`. In stale, click Done on the cut and check the corrected reply. In rules, Undo on Index keeps its question.

The rows come in stable tree order. Each row carries a stable conversation ID, title, agent, pilot ID if any, linked paths of node IDs and labels, turn ID and one optional line. Replace the line on every read, including when absent. For ended turns the dashboard shows up to two sentences of the latest agent reply (480 characters maximum). For running turns, including native requests, it shows the first line of the initiating message or the current active goal (160 characters maximum). Supply `askedBy` only when Core can attribute the initiating message. A team relationship alone cannot establish who sent it.

The rules derive the remaining fields from the individual or team view. Project user-facing placement from the current result holder, wait and view. A delegated return is a member with no action or shortcut. Keep native needs and interruptions visible at any depth. Omit non-visible conversations. Only attach member-only rows to a visible team. Send the precise reason from Work, Need or Stop, or Done. Include the goal word, whether a user action is available and which, and the known time in Unix seconds or null. Use the recorded transition time where available, never estimate missing times. Watch is current, catching up or the first loss time. Stale observations keep their warning. The renderer counts and groups only.

The Rust integration test generates `generated.ts` from the serialized types and a synthetic team. Only the preview imports values. The callbacks in `contract.ts` belong to the renderer. Run `cargo test -p rig-rules --test dashboard` to check for drift. Prefix that command with `RIG_UPDATE_DASHBOARD=1` to refresh after an intentional change. Open `/dashboard/?scene=rules` to see that team.

## Proof

Use headless Chromium with Playwright against the isolated page. Compare Mix at 1440 × 1000 and 760 × 1000. Check the reference scene, zero, one, long names, 200 conversations five levels deep and loss of watch at 02:10. Exercise group order, a deep shortcut, keyboard open and return, Done and Undo, sticky headings, clipping and a single changed row. Compare the untouched neighbours’ bounds.

Run from the checkout with `node_modules/.bin/vite desktop --config vite.config.ts --host 127.0.0.1`. Append `dashboard/?scene=many` to the printed origin. Other scenes are `one`, `empty`, `delegated`, `long` and `offline`. Omit the query for the sample scene. This adapts the mock conversations to See, with two interruptions and a single native answer request. Open shows just the selected example in a dialog. Done and Undo replace fixtures in memory. The preview uses the mockup’s licensed Inter asset and local styles because the app defaults to 13px on a lighter surface.

`RIG_CHROMIUM=/usr/sbin/chromium node desktop/dashboard/check.mjs` builds the isolated entry with the desktop Vite configuration, runs Playwright and writes screenshots to `artifacts/dashboard/`. The normal build has no import of this preview.
