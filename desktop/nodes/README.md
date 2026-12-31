# Nodes and the right side

**Keep my place.** Nodes and Conversations are fixed dashboards. A row opens or selects a tab. Reserve two equal, independently scrolling columns from first paint, even when everything is folded. The team sits below its pilot and above the chat at every width. Opening a card never moves the middle or headings.

One handler takes kind, ID and origin. Recorded links in either column open beside. An open target scrolls into view and lights up for 650 ms. The path, diagonal arrow, double click on a header and Alt+click change the middle. Ctrl+click and middle click open background tabs. Remember scroll, folds and one expanded card per middle in the tab. Unrelated targets stay in **Also open** with source and ×. Show three, N more and Close all. Never repeat a regular card there.

**Beside a conversation.** Show node links (three then more), Reports to, Working for it, Watching it and It watches. Show four people per list plus everyone needing Mathieu. A team card takes its most urgent status. Indent two levels and five lines plus deeper requests with “for [pilot]”. Keep question counts and permission actions by the name, with full command and request checks. Folded, say “1 in its team needs you”. Expanded, keep the tree fixed. Selecting a worker changes only the right chat and highlight. Within the same team show the branch below the middle. Show known cwd as a path. Rig has no workspace records yet.

**Nodes.** Share tree.ts ordering and ancestry with node-tree.tsx. Leave moves and deletion there. Start expanded. Each row has unchecked task count, four badges plus all needing Mathieu, N more and New conversation. Fold a branch to total tasks and union people by ID. Show each actual link. A worker without one appears on the nearest linked pilot’s nodes only when it needs Mathieu. Put unattached roots and remaining alerts last. Finished awaiting Mathieu stays as in the mockup. Done leaves. Keep put-away rules.

**Inside a node.** Create conversation opens a Ready chat in Conversations. New conversation adds another one. Each has its own composer and provider choice. Residents and their teams appear together. Visitors with another home appear under Also working here. Main stays visible after Done. Other finished work moves to Finished lately for three days and then Older.

**Contract and proof.** Core supplies ordered nodes with parent, title and saved Markdown task count, cwd and link history where recorded. Generate types and fixtures alongside dashboard rows with ts-rs. Rules supplies Conversation, open question counts and active wait target IDs. Reverse those edges for watchers, separate from pilot and freshness. Include history summaries past the dashboard’s 24-hour cutoff. Reuse Badge, TeamCard and reader. At 1440 and 760 fold House move over a deep permission and twice-linked worker. Expect one chip each. Follow Move pilot’s watchers and back. Compare headings, draft, selection and scroll. Delete before Send or lose the reply. Expect intact text and at most one launch.

## Desktop team cards

Open a member to read on the left and switch members in the team tree on the right. Choose another member to switch in place, or choose the selected member to fold the card. The tree scrolls independently when tall. The selected conversation owns the reply, delivery choice, history and permission controls. A member with its own ended visit still opens that visit in the middle.

Run `RIG_CHROMIUM=/usr/sbin/chromium node --test desktop/journal.test.mjs` for the production renderer and `mise run desktop-e2e` for real Electron with disposable profiles.

## Nodes preview

Open `/nodes/` for the synthetic 63-node tree. Links and New conversation report their destination in the preview. The host supplies the actual tab and composer. For a working example of that handoff, follow Nodes in the path of the node preview.

Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/nodes/check.mjs` at the repository root. Regenerate both contracts and examples with `RIG_UPDATE_DASHBOARD=1 cargo test -p rig-rules --test dashboard --test nodes`. The fixture in `rules/tests/many.txt` keeps the mockup’s node and link structure. It uses representative turn endings, requests and timed waits.

## Inside a node

The first personal chat on a fresh node is Main and takes the node title. Choose another resident or None in the Main selector. The chat’s Nodes menu moves its home independently of work links. The original node, its folder and instructions stay with the first message. A deleted launch node must be restored before sending.

Each Ready chat has a stable creation UUID, a separate edit token and a single writer across windows. Closing waits for saves. Core starts the provider only on Send and consumes the exact saved draft in the reservation transaction. A lost reply uses the existing receipt and Check flow. Explicit model choices survive restart under the chat UUID.

Use the lock beside either title to pause proposals. The sparkle opens the available choices and accepts a naming hint. Summarize node and Refresh summary use the saved note and contributions across conversations. See the [reader contract](../../docs/ARCHITECTURE.md#node-homes-and-readers) and [Electron tests](../pages-homes.test.mjs).

### Preview

Open `/conversation/?scene=node`. The path leads to a two-node example of Nodes with working New conversation. The paper is a read-only stand-in. The editor, its saving and history, real launch and process recovery stay outside this preview. Drafts and checks live in their mounted node tab until reload. No provider or profile is contacted.

The host passes ancestors, the node and conversation IDs with recorded ended links to `inside`. It supplies the current rows plus history in the same Conversation shape. For history, activity is Done and since is the time of Done, even outside the dashboard and Undo windows. A current link wins over a past one. No workspaces are inferred from folders.

Send passes the first message and the node to read under one key. The host supplies a user-owned conversation. This example names it from up to six words. Append `#deleted`, `#refused`, `#pending` or `#lost` before Send to exercise each outcome. Check launch looks up the existing key only. A pending launch needs explicit confirmation for the IDs the host returned. The conversation Chromium suite checks both widths, the three-day boundary, links, drafts, refusal and lost replies.

## Node files preview

Open `/conversation/?scene=files` in the desktop Vite preview. This scene supplies invented files, an in-memory document and two sample versions. It never opens a node folder. Use the folder button in a narrow pane, switch between files and History, and return to the draft. Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/conversation/check.mjs` for both layouts.

The desktop editor uses the same Documents view with its existing CodeMirror instance and saved revisions. Note is the SQLite document. The desktop reads the selected node folder through Core, including any real README.md. The tree appears with the first file or on request. Opening Files alone never creates a folder. History measures its own pane so a short stacked layout can open the comparison in a dialog.

## Figures in notes and Markdown files

Keep the explanation in Markdown. To draw a comparison, table or diagram, put a self-contained HTML fragment in a `rig-html` fence. The note stores the figure with the prose. In History, select a version and choose **Preview revision** to see them together.

```rig-html
<div class="flow">
  <section><b>Inbox</b><small>Four quotes</small></section>
  <div class="arrow">Filter by recipient</div>
  <section><b>Client A</b><small>Two quotes</small></section>
</div>
```

Use `.columns` for side-by-side sections or `.flow` with `.arrow` between steps. Both stack in narrow panes. Tables, `aside` callouts and `details` with a `summary` have built-in styles. Mark relevant values with `.keep`, `.exclude` or `.accent`, and strike through discarded rows with `.removed`. Include text labels so color is optional.

Inline JavaScript runs automatically when a figure opens, including in revision previews. Use inline CSS, SVG, data images and embedded data. The sandbox blocks external requests. Figures can read files in their own node through `rig.readFile`. Changing the Markdown resets the figure and its temporary storage. Chat displays fences as code.

Paths start at the node folder, even in nested Markdown files. Each call reads the current file, including when you open an old revision. Embed values directly in the note to preserve a snapshot. Reopening the preview or calling the method again picks up changes.

```rig-html
<output>Loading…</output>
<script type="module">
const text = await rig.readFile("data/quotes.json");
document.querySelector("output").textContent = JSON.parse(text).rows;
</script>
```

The promise returns a string for UTF-8 text up to 256 KiB and a data URL for supported raster images up to 4 MiB. Use the URL as an image’s `src`. Missing or inaccessible files reject the promise and show an error above the figure. Avoid absolute paths, `.`, `..`, symlinks and hard links. Limit concurrent reads to 16 per figure. Figures cannot list folders or write files.
