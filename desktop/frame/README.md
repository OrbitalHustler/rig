# One frame for Rig

**Find who needs me and come back where I was.** One session, facts per connection. R offers another window (Ctrl+Shift+N). The 44 px top bar drags the window. Keep all three window controls reachable when tabs overflow.

## What belongs here

All of this computer is fixed. Custom spaces store chosen node IDs, loose conversations and workspaces. Show chosen nodes without a chosen ancestor as roots in tree order. Include all descendants. Move a branch out and it leaves unless independently chosen. The editor shows picks beside the result and explains inherited membership. No exclusions. In All, offer New space on a node or Go to its space for an existing single-root choice.

One linked member brings the team. Two projects can share a team, counted once in each and once in All. Use rules attention and activity by ID. Watching never changes membership. Unlinked conversations appear in All and their starting space. “No node” and “In Kitchen” change the node or spaces. On linking, drop that loose choice and follow the node. Include workspaces through recorded links and teams only.

## Four lists

The [conversation sidebar](conversationList.ts) lists requests and interruptions newest first. A normal completed reply stays with its node until marked Done. Other conversations form one tree ordered by the newest activity in each sibling branch. The main chat takes the node name. Its chevron toggles the branch. A separate count reveals workers, excluding requests already visible above. Omit empty branches and the redundant heading of a space configured with exactly one root. All keeps root headings. Fold quiet subtrees older than two hours under their parent. Keep the selection and running work visible. Recently done shows the ten newest Done receipts in the space, regardless of age.

Below Go to anything show Spaces with attention and working counts, Conversations grouped by attention and home node, Nodes and active Workspaces (folded, empty today). Temporarily reveal an outside branch or team reached by link without changing counts. Use 12 px steps, guides, brighter ancestors and hover overflow. Start at 236 to 330 px, narrow below 1100 px. Ctrl+B switches to letters and badges. Arrows fold, headings fill and restore. Drag dividers and right edge, double click resets. Respect reduced motion.

Keep For you behind the dashboard count. Its unique job is jumping to an urgent row, even deep down. Show all in page order with reason and pilot. Sidebar clicks open tabs.

Ctrl+K or + opens Finder. Empty shows spaces needing attention first, then others in sidebar order. Match all words anywhere in names, ignoring case, across this computer. Group by spaces, conversations including history, nodes, workspaces. Keep space order, otherwise prefixes first then source order. Include every matching result with its path or action. Keep exact #ID lookup, arrows, Enter and Escape.

## Opening and returning

One function takes kind, ID, origin and modifier. Dashboard, sidebar and search select a matching middle in this space or create a tab. Ctrl or middle click stays behind. Conversations and Nodes are fixed dashboards. Select exactly one dashboard or tab. Within tabs, links open beside. Conversation rows act once per click sequence. Opening a chat keeps its Home on the left and that exact chat on the right, including when visiting a Home outside the current space. Only a missing or deleted Home permits standalone viewing. A held pin stays left, links there change the middle. Alt+N starts beside or, from dashboards, in a tab.

Alt+C/V selects dashboards, Alt+1–9 tabs, Alt+W closes. Alt+Shift with digits or up/down changes space, Alt+backtick returns. Back and Forward restore visits including the right side. A fresh visit clears Forward. News and background opens leave history alone.

## One layout value

The primary renderer owns ordered spaces, picks, pins, held item and tabs with stable IDs, last view and optional names overriding the middle title. Each window remembers bounds, sidebar sizes and folds, selected space, selection per space, history and visits. Save middle, right, Also open with sources, folds, scroll anchors and focus per visit. Reuse body-checked editor positions. Drafts stay with their owners.

Seed a first visit from the shared last view. Moving updates that default and only this window. Close everywhere, selecting next, previous or Conversations as needed. Undo for eight seconds restores the slot without stealing focus. Skip deleted targets only after complete inventory. Preserve undoable node slots. Missing right folds, missing space returns to All.

## Takeover

1. Preview all four screens. Replace preview tabs and page-only navigation.ts with pure transitions. Reuse Finder and tab-bar.tsx reveal. Test Back to a scrolled worker with draft intact at both widths.
2. Replace app.tsx’s tree and tab strip around existing editing, management and saving. Pass layout through main.cjs and Core unread, replacing field picking and pages.rs’s typed layout.
3. Before enabling more windows, register IPC once and check each sender. The shared workspace serializes changes and saves one snapshot at a time. Report failure and retry latest. Test concurrent rename and scroll, close during navigation, deletion and restoring both windows after restart from the last confirmed save.

## Browser preview

Open `/app/`. In For you choose Migration tests, open Rig pilot, expand Live page sequence and choose its worker. Promote Live pages with the arrow, then go Back. Choose Try → a lot, then Move pilot for ten questions, Packing for a deep team and Nodes for a new conversation. Double click a tab to name it. Use the toolbar or Alt+Left and Alt+Right to retrace visits.

The browser holds one synthetic world until reload. Its starting rows and tree come from `rules/tests/many.txt` through the rules projection. Messages, approvals, replies to questions and launches only change example state. Workspaces have no records yet. The node body stands in for the editor. There is no Core or provider connection. Try → reset starts fresh with 20 nodes. Both Try choices clear the example layout and drafts. Several windows are outside this preview.

Use the plus in Spaces to create one or the dots on a space to edit it. Done applies the changes. Escape cancels. Alt+N starts a conversation and keeps unfinished text in this space. Pin and Hold are independent. At 760 px, try Ctrl+B with a held conversation. If all three panes cannot fit, the right side sits below the middle.

Chromium sends mouse Back and Forward as mouseup buttons 3 and 4. The preview cancels the browser action there. In text fields Alt+Left and Alt+Right move by word using native Mac editing or Chromium Selection.modify. Outside them the same keys retrace visits. Undo in the tab strip restores the closed tab without switching away from what you are reading.

Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/frame/check.mjs` for the two widths. Regenerate the fixture with `RIG_UPDATE_DASHBOARD=1 cargo test -p rig-rules --test nodes`.

## Desktop 6a reachability checklist

Use the desktop suite on a disposable profile. Check each path with the sidebar expanded and check that a narrow window still offers the same actions.

- Create a root, sibling and child. Rename, copy the node number, select a range, drag a branch and move with the keyboard. Use the row menu, delete, undo and restart.
- Write Markdown, undo an edit, open History and restore. Deny a save and recover the local draft. Keep the editor, selection and scroll when returning.
- Find by title and number with Ctrl+K. Open in front and behind. Traverse Back and Forward and close a tab. Keep the saved slots through startup and branch restoration.
- Enter Conversations, jump from For you, open All beside Nodes, reveal put-away conversations, check uncertain launches, Done and Undo.
- Start Claude and Codex, choose a folder, link and import a chat, use its actions menu, open in Herdr, read Chat and Journal, follow journal links, write and recover a draft. Check that a conversation opens beside its Home, including from a background tab.
- Exercise minimize, maximize, restore and close, including a refused close. Keep recovery and incident menus reachable.

## Desktop 6b, spaces and named tabs

Choose New space under Spaces or in a node’s menu in All. Choose a branch to include all its descendants. The right column shows the result before Done saves. Search to include an individual conversation. The dots beside a space reopen its choices. Removing a space leaves its nodes and conversations intact.

Double click a tab to name it. Clear the name to follow the title again. Alt+Shift+1 through 9 or Alt+Shift+Up and Down switch spaces. Alt+backtick returns to the previous space. Alt+C and Alt+V open its dashboards. Alt+1 through 9 select tabs. Go to anything can lead outside a space.

Workspace stores the choices and each space’s navigation in the existing frame value. Starting from the directory saves the launch key with the current space before dispatch. A refused save leaves the launch unsent. A new conversation stays in the starting space while it has no links. Once linked, it follows its nodes. Individual picks apply either way. The shared page tree and conversation inventory supply membership even for chats with no dashboard row. Only See supplies status and attention.

## Desktop 6b, pins and panes

Hover or focus a node or conversation for Pin and Hold. Each space keeps its own choices. Pin puts a shortcut at the right of the tabs. When space is tight, open the pin menu there. Hold keeps one item at the left, including beside a dashboard. Its links open in the middle. The same item has only one visible editor. Select another tab to see the held item again.

Open a conversation’s node on the right, then choose another conversation on that node. It appears under Also open, with a link back to the node. Fold the card to keep that link, or use the cross to remove it. After three cards, expand the count to see the rest. Direct links appear once in their normal list. Each middle remembers its own cards.

Closing a tab offers Undo for eight seconds. It restores the slot and name without switching away from what you are reading. Each visible Codex conversation has its own live subscription and draft. Journal and folding stop just that reader.

## Desktop 6c, Go to anything

Press Ctrl+K, click the sidebar search or choose + after the tabs. With no query, select a space. Type words in any order or use a number. A matching conversation and node can share a number. Both appear in their own groups. Node numbers also match in part.

The search includes Done and put-away conversations. Open a Codex chat or node without changing space membership. Ctrl-click or middle-click opens a background tab. A terminal result opens in Herdr. Check launch checks only that unconfirmed conversation. Workspaces are absent until Rig tracks them.

## Desktop 6d, two windows

Choose R → New window or press Ctrl+Shift+N. Repeat to focus the other window. Move it to another desktop with your window manager. Each window keeps its own space, selected tab, history, scroll and size. Naming or closing a tab affects both views of that space.

Both windows show the same words. Choose Edit here to take over a node or message. A shared draft keeps saving during the handoff. A live chat stays connected until the last reader leaves.

Closing either window closes both. Rig waits for drafts and layout before it exits. If a save fails, both stay open. Choose R → Use one window to keep just the original window. The next launch restores the saved arrangement.
