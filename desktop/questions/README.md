# Questions and the inbox

**One card per question.** Extend `rig_rules::team::Content` with `Question { text, why, choices }` and `Answer { question, text }`. Keep `Cause::Message(id)`. Your turn and Chat show the same open question. Asking leaves work running. Done leaves questions open. If the asker was deleted, offer Close and keep any draft.

| Agent command | Rig replies |
| --- | --- |
| `rig ask "Which day?" --why "Book van" --choice Friday --choice Saturday` | `301 asked. Go on. The answer comes to your inbox.` |
| `rig read` | `Asked 301 · Which day?` or `Inbox 302 · You · Which day? Friday` |
| `rig take-back 301` | `301 taken back` or `301 already answered. See 302.` |
| `rig later 302 "After the quote"` | `302 still open · After the quote` |
| `rig done 302 "Booked Friday"` | `302 closed · Booked Friday` |

Why and choices are optional. Core identifies the caller, numbers cards and replays results by command ID. Only the asker withdraws. `rig read` lists the caller’s open questions and incoming cards. Core records the returned inbox and command reply together. That delivery counts as Read without a provider turn. The holder can close it with a few words or leave a Later note. No timer.

**Panel above Chat.** In Try → A lot of everything → Move pilot, ten fit at 760 px. Show one with context, choices, own words, Back, Next and Show where it asked. A choice advances to the next blank unless typing. Click a mark to jump. Green means drafted, white means current. Fold to the header. See all scrolls separately with answers and ticks. Dashboard quick choices share drafts. Typing in Chat never answers a question.

Core saves choice, words and tick by conversation and question. Restore committed drafts on restart. Keep edits visible on save failure. Picture references and a side talk’s last reply can join later.

**Send 2 answers** submits checked drafts only, choice plus words. In one transaction close each selected question still open from that asker to Mathieu and create a linked answer card per question. Clear only matching drafts. If withdrawal won, show “Taken back · answer not sent”, keep the words for copying and send the rest. If Send won, withdrawal returns the answer number. Retrying creates nothing twice.

Answers go Now. Join the running turn or wake the asker with a single batch containing each card number, question and answer. Notes wait. Mail wakes waiters through settle. User stops and cuts stay held. Show “Sent, not read yet”, “Read” on command or turn evidence, then closing words. Show uncertain delivery without automatic retry.

**Inbox · 9** beside Chat and Journal counts open cards held by this conversation. Open first, Closed below. Show sender, time, text and unread, read, Later note or outcome. `rig:card/302` opens the exact Chat item, paging back if needed. Keep a Rig entry before delivery. On unclaimed user mail offer Send now, Edit and Remove. Core serializes all three with claim. Edit excludes the card from dispatch, reminders and command read. After any claim or read, its words stay locked even after handoff. Put back replaces the text. Cancel, leave or restart restores the original and keeps the draft.

**Codex, same panel, separate Send.** In a private test, Codex 0.179.0 in Plan mode reissued `item/tool/requestUserInput` to a joining client. Answering one of two resolved both. Require the full group. Show header, question and option descriptions. Own words for `isOther` or absent options. `isBlocking` controls the waiting label. Secret requests stay in the terminal. Bind drafts and replies to the exact live request as for permissions. Reply with `{answers: {id: {answers: [text]}}}` by question ID. Retire on resolution. On loss show uncertainty, keep words for copying and never resend as mail.

**Checks.** S4 with ten questions, restart, two selected and both withdrawal orders. S2/S12 with one delivery, separate closures and one reminder. Race Edit with command read. Either the agent receives Friday and editing fails, or Edit wins and the replacement is the first version visible. Follow same-time links. Replace a native request mid-click.

### Preview

Open `/conversation/?scene=questions` for the ten questions, Inbox and a separate chat draft. With Inbox open, append `#read` to simulate the agent reading the available cards. Try `?scene=withdrawn` for withdrawal of the first selected question during Send or `?scene=native` for a two-question Codex request. Append `#reissue` to replace that request.

The screen takes controlled snapshots and actions scoped to the conversation. Only synthetic data runs in this preview. Browser storage keeps example answer drafts, inclusion ticks, retained words and edited notes on reload. Use sample text. Card links use conversation-wide item IDs so regrouping messages into turns leaves them intact. Other example activity resets. Core persistence, CLI transport, dashboard shortcuts and provider integration are outside this screen. Pictures and side talks come later.

Run `RIG_CHROMIUM=/usr/sbin/chromium node desktop/conversation/check.mjs` for both widths.
