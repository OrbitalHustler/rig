# Working on a Rig page

Start with a blank Markdown page. Write a thought, delegate a paragraph and put the result back where the question came up. A page can grow into a live overview of several agents without anyone designing a dashboard in advance.

These are interaction ideas to try. The [roadmap](PLAN.md) sets implementation scope. The [conversation design](CONVERSATIONS.md) explains how agents work together.

## Files

Show files opens the node folder. If it does not exist, choose Create folder. Use the copy icon beside Files to copy its path. Moving or renaming the node leaves that path intact. Note remains the editable SQLite document even if the folder contains README.md.

Expand a folder and select a file for a read-only preview. Previews refresh while open and on return. Text, Markdown and HTML have a 256 KiB limit. PNG, JPEG, GIF, WebP, BMP and AVIF images can be up to 4 MiB. Links and special files stay unavailable.

HTML opens with scripts off. **Source** shows the markup. For a trusted, self-contained prototype, choose **Run scripts** to run inline JavaScript in a sandbox. External resources and neighboring files are unavailable. Changes inside the preview are temporary. Editing the HTML file or leaving the preview turns scripts off again.

Listings examine at most 512 entries per directory and 2,048 overall, with 32 expanded folders and up to 32 path components. A partial listing says so.

Starting a Codex conversation from a node includes its folder in the conversation’s workspace. With workspace-write enabled, the agent can save shared files there. Its original working directory stays the same. Linking a conversation later does not add access.

Choose **Show files → Git** to inspect checkouts recorded during work on this node. Select a conversation number to open its chat. **Local vs HEAD** shows staged and unstaged changes together and lists untracked files by name. **Commits since main** compares the branch tip with its common ancestor with local main. Select a tracked path to read its patch. **Refresh** checks again. The view shows up to 500 paths and 256 KiB per patch. It skips submodule changes.

## Links in chat

Use ordinary Markdown links and images. Relative paths start in the conversation’s working directory. Absolute paths and local `file:///` URLs work too. Rig accepts local HTML and raster images in that directory or the profile’s nodes and conversations folders. Web links open in the default browser.

Click an HTML link to run a mockup in a sandboxed tab. The mockup can use scripts, temporary browser storage and supported web assets under its own folder. Network resources, symlinks and files over 32 MiB are unavailable. Use the tab menu to reload, open in the browser, reveal the file or copy its path.

Mouse Back returns to chat. Forward brings back the live mockup. Open preview tabs reload automatically when their files change, even in the background. Opening a link again reloads the same tab. Closing the tab or quitting Rig ends the preview. Local image links show a thumbnail below the link text. Click either the text or thumbnail to open a larger tab.

## Markdown editing history

**History** saves pending edits and shows note revisions and journal entries together, newest first. It includes entries from work on the node and entries linked to it directly. An entry that qualifies both ways appears once. Select an entry to read it, then choose **Open journal** to visit the source conversation. **Earlier versions** loads more revisions into the same timeline.

Select a revision to compare it with Current. Red lines go away and green lines come back. **Bring back** restores the title and Markdown together. To undo it, bring back the version it replaced. If the page changes while you compare, reopen History before deciding.

History keeps the last edit of each sitting. Edits less than 15 minutes apart stay together across restarts. Creation, copies, command publications and restorations each stand alone. Older pages start with **Before history**. Deleting a page keeps its history. Restore the page in the tree to open it again.

Each page keeps its own undo and redo history, cursor, selection and scroll position while Rig is running. Closing a tab or navigating away keeps this state available. Reopening the same page starts a new undo group. Ctrl+Z in Markdown changes only that page. Navigation and sidebar deletion undo stay separate. Restarting clears the editor history.

An external title or text revision clears that page's undo and redo history, including in closed tabs. Later local undo stops at the external revision. Other pages keep their histories.

Keep typing if Core disconnects. The footer shows that edits are unsaved. After about a second without confirmation, the editor keeps a private recovery copy and updates it while you type. A sudden power loss can still lose edits since the last copy. Reconnecting and reopening use the same checks against the saved text. A failed write waits for **Retry**.

If another client changes or deletes a page with local edits, the editor pauses autosave for that draft. Choose **Review drafts** to inspect and copy the local title and Markdown. **Keep as new page** preserves the other client's version. **Discard and reload** accepts the saved state. Switching pages keeps unresolved drafts available, and they must be resolved before closing. Agents use the same [page commands](CLI.md#page-commands) as a terminal user.

## From a sentence to a side conversation

On the Authentication page, write “What happens when two tabs refresh the same token?” Select the sentence and choose **Investigate this**. Keep typing while the investigator works. The original sentence stays intact.

Try four ways of showing that same conversation on the page.

| Presentation | What appears | When it helps |
| --- | --- | --- |
| Margin icon | A small status mark beside the sentence | Keep a long document easy to read |
| Inline link | A live title or a label you wrote | Refer to the investigation in prose |
| Embedded card | Title, state, latest update, result and quick reply | Follow work that matters right now |
| Embedded result | The output itself, such as a maintained journal section | Read the result in the surrounding document |

Hover or focus the icon or link to preview the card. Open the conversation in a tab, beside the note or in an attached terminal. Change the presentation without creating another conversation. Keep the reference intact as the conversation [updates its title](CONVERSATIONS.md#let-a-conversation-maintain-its-title).

When you return, the link might read **Concurrent refresh can invalidate both tabs**. The card offers the reproduction. You can learn the conclusion, inspect the evidence or ask a follow-up without searching through terminals.

## Write and connect ideas like Obsidian

Use [Live Preview](https://obsidian.md/help/edit-and-read) as the editing reference. Render headings, emphasis, lists, links and checkboxes inline. Reveal Markdown syntax near the cursor and hide it again as the cursor moves away. Keep a source mode for precise editing. Use proportional type for prose and monospace for code. Paste screenshots directly into notes.

Type `[[` to search pages, conversations, messages and outputs. Link to a whole investigation or a specific finding. Offer [hover previews](https://obsidian.md/help/plugins/page-preview) and a keyboard equivalent. Show backlinks so a reader can discover which notes and conversations reference this one.

Try [embedding](https://obsidian.md/help/embeds) a section or result by reference. This sketch illustrates what someone might write by hand. The syntax and storage format remain open.

```markdown
# Authentication

## What we learned
![[Investigator#Findings]]

## Since yesterday
![[Journal keeper#Latest update]]

## Before merging
![[Reviewer#Outstanding issues]]
```

Let the author choose between a live reference and a snapshot when a decision depends on the exact wording. A live reference follows its source through renames. Keep the reader's own text, selection and scroll position stable when an agent publishes an update.

## Rearrange and delegate like Notion

Borrow the convenience of [blocks](https://www.notion.com/help/what-is-a-block) while exploring how far plain Markdown can take us. A paragraph should be easy to move, transform or send to an agent. Nobody needs to think about blocks to type a sentence.

- Type `/` for headings, checklists, code, dividers and collapsible sections. Offer Rig actions there too. Create a child page, start or link a conversation, embed a journal or insert an agent's latest output.
- Reveal a handle on hover or keyboard focus. Drag one paragraph or several. Offer **Turn into**, **Move to**, **Copy link**, **Create child page**, **Send to agent** and **Investigate this** on a selection. Show what context will be shared.
- Fold background, previous attempts and technical details under a concise summary. Let a journal keeper maintain the details while a reader skims the decisions.
- Explore [synced content](https://www.notion.com/help/synced-blocks). The same summary could appear on a conversation, its parent page and a morning overview. Keep one authoritative source. Make it clear where an edit goes and respect the source's permissions.

## Navigate and triage like Linear

Keep the page quiet until someone wants to act. Offer the same contextual actions through the keyboard, command menu and right-click. With text selected, prioritize delegation. On a conversation, suggest opening Herdr App, adding a journal keeper, requesting a review or revealing its page.

**Peek.** In a tree or list, hold Space to inspect the focused item and release to return. Show a note, the latest agent response, an outstanding question, changed files or a preview link. Try scanning ten conversations without opening ten tabs. Preserve focus and never intercept a space typed in the editor. See [Linear's Peek](https://linear.app/docs/custom-views).

**Inbox.** Collect decisions, approval requests, completed results and reminders across pages. Navigate with J and K or arrows. Reply, delegate, mark read, snooze or jump to the source. Snoozing a request leaves the underlying decision pending. A personal coordinator could help prioritize this view. See [Linear's inbox](https://linear.app/docs/inbox).

### Candidate shortcuts

Test these with real editing and keyboard navigation before fixing bindings. Every action should also be discoverable with a mouse.

| Keys | Action outside text entry unless applicable |
| --- | --- |
| Ctrl+K | Open contextual commands |
| Ctrl+P | Find a page, conversation, message or output |
| Ctrl+T and Ctrl+W | Open or close a tab |
| Space | Peek at the focused item |
| Enter and Shift+Enter | Open the focused item in a tab or split |
| Ctrl+Enter | Start a conversation from the current context |
| Alt+Left and Alt+Right | Navigate back or forward |

## Compare layouts on the same work

Keep the tree compact. Use the same page symbol for parents and leaves, disclosure arrows for branches and subtle indentation guides. Try inline creation and renaming, drag and drop, favorites, custom icons and attention counts on collapsed branches. Send at the foot of a node opens Codex beside the editor with the first message. Link existing sits above the grouped conversations. Older folds settled history behind a count and search. In All conversations, New Codex shows the managed directory and shared daemon home. Its numbered row opens text history and replies in Rig. Herdr opens the native terminal. New Claude shows the full managed directory, CCAM account and trust scope before launch. Start automatically trusts the displayed nodes root for all current and future pages on that account. Each page keeps its own files independently of the tree. Notes stay in SQLite.

Compare a document with conversations below it, a collapsible right panel and conversations that open as full tabs. Try combining the panel with tabs and split views. Use a long note, two agents on one page and a narrow window. Can you keep writing while checking a result?

Prioritize writing, inline editing, navigation and the command menu first. Then try links, previews, slash commands, delegation, folds and live results. Test paragraph dragging and backlinks as the collection grows. Revisit the inbox and shared editing once real usage shows where people lose time.
