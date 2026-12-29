# Nodes and the right side

**Keep my place.** Nodes and Conversations are fixed dashboards. A row opens or selects a tab. Reserve two equal, independently scrolling columns from first paint, even when everything is folded. The team sits below its pilot and above the chat at every width. Opening a card never moves the middle or headings.

One handler takes kind, ID and origin. Recorded links in either column open beside. An open target scrolls into view and lights up for 650 ms. The path, diagonal arrow, double click on a header and Alt+click change the middle. Ctrl+click and middle click open background tabs. Remember scroll, folds and one expanded card per middle in the tab. Unrelated targets stay in **Also open** with source and ×. Show three, N more and Close all. Never repeat a regular card there.

**Beside a conversation.** Show node links (three then more), Reports to, Working for it, Watching it and It watches. Show four people per list plus everyone needing Mathieu. A team card takes its most urgent status. Indent two levels and five lines plus deeper requests with “for [pilot]”. Keep question counts and permission actions by the name, with full command and request checks. Folded, say “1 in its team needs you”. Expanded, keep the tree fixed. Selecting a worker changes only the right chat and highlight. Within the same team show the branch below the middle. Show known cwd as a path. Rig has no workspace records yet.

**Nodes.** Share tree.ts ordering and ancestry with node-tree.tsx. Leave moves and deletion there. Start expanded. Each row has unchecked task count, four badges plus all needing Mathieu, N more and New conversation. Fold a branch to total tasks and union people by ID. Show each actual link. A worker without one appears on the nearest linked pilot’s nodes only when it needs Mathieu. Put unattached roots and remaining alerts last. Finished awaiting Mathieu stays as in the mockup. Done leaves. Keep put-away rules.

**Inside a node.** Path starts at Nodes. Keep the app.tsx editor, drafts, save errors and scroll restoration. Replace embedded Conversations with Here now once per team, Finished lately for three days after Done, Moved elsewhere for recorded ended links and searchable Older. Mentions never change links. New conversation focuses the node’s bottom composer. Send starts a conversation reporting to Mathieu with the node to read and first words as name. Reuse keyed start and pending-launch confirmation. Open beside on success. Keep text on refusal or uncertainty and reconcile before retry.

**Contract and proof.** Core supplies ordered nodes with parent, title and saved Markdown task count, cwd and link history where recorded. Generate types and fixtures alongside dashboard rows with ts-rs. Rules supplies Conversation, open question counts and active wait target IDs. Reverse those edges for watchers, separate from pilot and freshness. Include history summaries past the dashboard’s 24-hour cutoff. Reuse Badge, TeamCard and reader. At 1440 and 760 fold House move over a deep permission and twice-linked worker. Expect one chip each. Follow Move pilot’s watchers and back. Compare headings, draft, selection and scroll. Delete before Send or lose the reply. Expect intact text and at most one launch.

## Desktop team cards

Open a member to read on the left and switch members in the team tree on the right. Choose another member to switch in place, or choose the selected member to fold the card. The tree scrolls independently when tall. The selected conversation owns the reply, delivery choice, history and permission controls. A member with its own ended visit still opens that visit in the middle.

Run `RIG_CHROMIUM=/usr/sbin/chromium node --test desktop/journal.test.mjs` for the production renderer and `mise run desktop-e2e` for real Electron with disposable profiles.

## Nodes preview

Open `/nodes/` for the synthetic 63-node tree. Links and New conversation report their destination in the preview. The host supplies the actual tab and composer. For a working example of that handoff, follow Nodes in the path of the node preview.

Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/nodes/check.mjs` at the repository root. Regenerate both contracts and examples with `RIG_UPDATE_DASHBOARD=1 cargo test -p rig-rules --test dashboard --test nodes`. The fixture in `rules/tests/many.txt` keeps the mockup’s node and link structure. It uses representative turn endings, requests and timed waits.

## Inside a node

Each node has one first-message draft shared by both windows. Core saves edits in node_draft and loads them at startup. The saved edit ID doubles as the launch key. A late launch can only clear its own draft. Closing waits for saves and stays open on error. Core saves the first message with the conversation reservation. The agent gets the node address, ancestry, folder and a read command separately from the message. The page stays open beside the new conversation. A settled first observation goes into Older. Done stays in Finished lately for three days.

### Preview

Open `/conversation/?scene=node`. The path leads to a two-node example of Nodes with working New conversation. The paper is a read-only stand-in. The editor, its saving and history, real launch and process recovery stay outside this preview. Drafts and checks live in their mounted node tab until reload. No provider or profile is contacted.

The host passes ancestors, the node and conversation IDs with recorded ended links to `inside`. It supplies the current rows plus history in the same Conversation shape. For history, activity is Done and since is the time of Done, even outside the dashboard and Undo windows. A current link wins over a past one. No workspaces are inferred from folders.

Send passes the first message and the node to read under one key. The host supplies a user-owned conversation. This example names it from up to six words. Append `#deleted`, `#refused`, `#pending` or `#lost` before Send to exercise each outcome. Check launch looks up the existing key only. A pending launch needs explicit confirmation for the IDs the host returned. The conversation Chromium suite checks both widths, the three-day boundary, links, drafts, refusal and lost replies.

## Node files preview

Open `/conversation/?scene=files` in the desktop Vite preview. This scene supplies invented files, an in-memory document and two sample versions. It never opens a node folder. Use the folder button in a narrow pane, switch between files and History, and return to the draft. Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/conversation/check.mjs` for both layouts.

The desktop editor uses the same Documents view with its existing CodeMirror instance and saved revisions. Note is the SQLite document. The desktop reads the selected node folder through Core, including any real README.md. The tree appears with the first file or on request. Opening Files alone never creates a folder. History measures its own pane so a short stacked layout can open the comparison in a dialog.
