# Linked conversations

**Add help without interrupting the work.** From any conversation, choose **New linked conversation**, pick a starting role or write instructions, then start it. For a one-off question, select a message and choose **Investigate in a new conversation**. Rig keeps a way back to the exact source.

This is product design. The [roadmap](PLAN.md) separates the next experiments from future capabilities.

## Six ideas are enough to describe the interaction

| Concept | Question it answers |
| --- | --- |
| Node | Where do I keep notes and find this work again? |
| Conversation | Which agent can I talk to, inspect or resume? |
| Link | Which conversations or specific messages are related, and why? |
| Trigger | When should the helper wake up? |
| Access | What may it read, change or send, and where? |
| Memory | What should the next invocation know? |

Create a link between existing conversations as easily as starting a new one. The page tree organizes work. Links can cross branches and a coordinator can watch several conversations. Linking alone grants no access and starts no automatic replies.

Show the relationships on demand. Select a conversation to open it. Select a link to inspect the source, instructions, last run, next wake and permissions. Pause, edit or remove the link without closing the source or deleting its history. A graph view is an option to explore once a simple list gets hard to follow.

## See what a conversation is producing

Ask a coordinator in Rig to start two linked conversations, one for the web UI and one for the Herdr sidebar. With permission, it can launch both, follow their progress, inspect their results and send follow-up instructions. You can take over either conversation directly. Nobody needs to remember which terminal pane contains which agent.

Let each conversation publish a short, changing update on the owning page and in the coordinator's view. The agent doing the work knows which result is worth opening right now. A mockup session might look like this.

| Conversation | State | Latest update | Open |
| --- | --- | --- | --- |
| Web UI | Working | Three layouts ready. Checking narrow windows. | Compare previews |
| Herdr sidebar | Needs input | Should a collapsed group show separate counts? | View screenshot |

Keep the current activity separate from the latest useful output. When the web agent moves on to keyboard navigation, its preview should stay one click away. A result can be plain text, a file, a screenshot or a named URL. Sometimes a single sentence is enough. Let the agent update the same place without filling the transcript with progress messages.

Open the result directly or jump to the conversation that produced it. Show when the update was published and distinguish an expired preview from an available file. Keep the last useful result discoverable after the agent stops. A coordinator can surface selected results together so the user can compare them without reading each transcript.

Start by trying a short update and an optional link. Leave open whether the agent publishes through a command, a file it maintains or another interface. Keep runtime state separate from the agent's own description of its work.

## Let a conversation maintain its title

A side conversation may start with a vague question. Once the investigator understands the problem, its title can tell the reader what it discovered. Use the same conversation identity wherever it appears as a [margin icon, inline link or card](PAGES.md#from-a-sentence-to-a-side-conversation).

Try a disposable fork for one narrow decision. Ask it “Does the current title still describe this conversation? Keep it unless a different title would make this easier to recognize.” A useful title can evolve from **Investigate refresh** to **Two tabs race to refresh a token**. Keep transient progress such as “Running tests” in the activity line. Avoid presenting a hypothesis as a confirmed result.

1. When automatic titles are enabled, mark the conversation for review after new meaningful activity. Try every few completed turns or at most five minutes after the first unchecked change, whichever comes first. Do not reset the deadline on each new message. Check once when work finishes if needed. Leave quiet conversations asleep.
2. Fork the source at a known point if supported and permitted. Give the helper the current title and permission to propose only a title change. It can return **keep**. End the worker without adding its prompt or answer to the working conversation.
3. Apply a suggestion only while it still matches the source and title revision. If the user renamed the conversation, keep their choice. If newer work made the result stale, skip it and consider the newer activity on the next check. A title change cannot trigger itself.
4. Refresh automatic labels across views. A user can pin a title, switch back to automatic naming or write a local alias on one page. Never rewrite authored prose or break an old reference.

A fork of every turn may cost more than it saves. Compare it with a short excerpt of recent changes. Measure title usefulness, churn, latency and cost. Verify how the provider handles temporary history and permissions. A discarded worker must leave the source conversation untouched.

## Give a temporary helper one small job

The source continues working. A helper examines an authorized point in its history, decides whether anything warrants an update, publishes at most the requested result and exits. Keep the outcome inspectable without accumulating permanent sidebar entries or adding maintenance messages to the source.

| Job | Opportunity to check | Useful result |
| --- | --- | --- |
| Title keeper | A few turns or a time limit | A recognizable title if the subject changed |
| Summarizer | Meaningful progress | A brief explanation of the current approach |
| Result curator | A new output appears | A working preview, file or screenshot worth opening |
| Question detector | A turn ends | A specific unresolved decision for the user |
| Journal keeper | A scheduled or event-driven wake | A durable entry with evidence |
| Decision extractor | A discussion settles | The choice, its rationale and a link to the discussion |

These are possible uses of one pattern. Try one before building a general system. Derive elapsed time, provider state and explicit approval requests directly from events. Use a model where interpretation adds value. Allow no change as a successful outcome. Keep temporary runs within the same access, scheduling and spending limits as other observers.

## Each conversation owns one question

Let the work branch at any depth. Each conversation decides what it can handle, which independent questions to delegate and which results it needs before it can continue. Run independent branches as soon as inputs and resources allow. Only the conversation waiting on a dependency needs to pause.

Each parent evaluates its direct children's evidence and returns a conclusion to its own parent. The user can drill down to an individual experiment without managing the whole tree. A new question can produce a new branch without changing the plan for its siblings.

Separate the logical tree from execution. Many conversations can exist with only a few workers running. Bound total concurrency and shared resources across the whole effort. A sleeping parent should release its worker so a child can run. With one free worker, nested delegation must still make progress.

## A rendering investigation that branches and rejoins

Ask an agent why a game frame takes so long. It profiles a repeatable scene and writes a report showing where the time goes, with links to the captures. You and the agent pick three bottlenecks to investigate. The report is a working document. Its author or another authorized conversation can watch it and respond when the selected priorities change.

The coordinator starts one linked investigation per selected bottleneck. Each gets the relevant section, the report revision, the baseline and the question it owns. The report stays the place to see all three outcomes. Editing a paragraph should never silently launch the same work twice.

One investigator has three competing ideas. It can fork from its current understanding and ask each fork to test one idea. Other investigators can proceed directly. No fixed number of levels or mandatory workflow is needed.

```text
Frame-time report
├── Investigate draw calls
│   ├── Try batching
│   ├── Try instancing
│   └── Try culling
├── Investigate shadow passes
└── Investigate texture uploads
```

The branches can prepare changes in isolated checkouts. Use the same scene, hardware, build settings and baseline. Schedule measurements separately if sharing the GPU would skew results. Each branch returns timing evidence, visual checks, trade-offs and a link to its change. A negative result is useful too.

### Wait without keeping the parent running

The investigator asks Rig to wake it when all three experiments finish or after 20 minutes, whichever comes first. The wait belongs to Rig. Once Rig has recorded the children, deadline and return point, the parent process can exit if the provider supports recovery. A future background service could keep the wait alive after the desktop closes.

Show **Waiting for 3 experiments** on the conversation. As results arrive, show progress and let the user inspect any branch. If two finish by the deadline, restore the investigator with both results and the third branch's current state. Let it compare, extend the wait or request intervention. A timeout alone neither cancels a child nor counts it as a failure.

If all finish together, resume once. Include failures and cancellations so the parent never waits forever on a child that has already stopped. Preserve late results, including those that arrive during a restart. A restored parent must be able to find the original children without dispatching replacements.

### Return a decision to the report

The investigator compares the alternatives and explains its recommendation. The coordinator gathers each investigation's conclusion, updates the original report and flags unresolved decisions. Retest the combined change in the original scene. Independent savings may overlap. Keep a path from a recommendation to the experiment, its evidence and the source conversation.

Try ordinary resumption first. If dispatch history becomes distracting, experiment with restoring from a point just before the forks and supplying a compact record of assignments, outcomes and outstanding work. Retain the complete audit trail. Measure the context saved before introducing selective replay. The parent still needs to know what it already delegated.

## Starting roles

Each role is a set of editable defaults. From **Add watcher**, pick a preset or write a mission, choose triggers and grant access. Save a useful combination as a reusable preset.

### Investigator

An implementer mentions that two tabs can refresh the same token. Right-click that message, ask whether a race is possible and keep the implementation moving. An investigator gets the selected message, authorized supporting context and a reference back to the source. Its experiments stay in a separate conversation. Return a finding with evidence, then choose whether to share it with the implementer.

### Journal recovery

For the first automatic journal, a timer tells Core when to check. The saved setting, the last reviewed position and the source history determine whether work is due. Recheck on startup, even if no new event arrives. Manual generation remains available on demand.

- Review five new completed turns together, or review a smaller batch once the conversation has been idle for five minutes. An active turn prevents the idle trigger. If the completion time is unknown, wait for the count threshold or a manual request.
- A quiet result advances the review position. The next published entry still covers everything since the previous publication. For example, a quiet review of turns 6 and 7 followed by five more turns produces a candidate covering turns 6 through 12.
- Freeze the source identity and range for the attempt. Reserve the attempt before external work. The keeper can only propose an entry or a quiet result. Rig verifies the source again and commits the outcome, positions and attempt completion together.
- During an ordinary upgrade, drain admitted work. After a crash, respect a surviving worker and read committed results before considering a retry. A missing receipt is insufficient evidence that no model call happened. Keep genuinely uncertain work visible and require explicit resolution before another paid attempt.

**Codex 0.179.0 experiment (#48).** A private daemon with simulated responses finished a persistent fork after its client was killed. The completed answer survived a subsequent daemon restart. Repeating a client message ID produced two model calls. Persistent forks advertised tools even when the caller requested isolation. A fresh persistent thread rejected explicit tool isolation. The fresh ephemeral excerpt keeper had no tools. Use that keeper for automatic journals. Its draft can be lost before publication. A future fork implementation needs equivalent isolation and recoverable execution identity.

### Journal keeper

Choose **Keep a journal** on a running conversation. Pick a Markdown page and ask the keeper to record decisions, discoveries, open questions and changes of direction. Skip routine edits. Link entries to the relevant turns.

One especially useful option is **fork the watched conversation on every wake**.

1. When a source turn finishes, capture that conversation's current point in history.
2. Fork from that point if the provider supports it and the permitted context matches. Give the fork the keeper's instructions and the existing journal. It already has the source context.
3. Record only meaningful changes. Leave the journal alone when there is nothing to add.
4. Finish the run and release the temporary worker. Keep the journal, source references and run outcome.
5. On the next wake, fork the source again at its new position. The previous keeper's conversation never becomes the starting point.

The link persists while workers come and go. The journal itself provides continuity. A user can inspect past runs and revise the instructions. A provider fork may omit earlier details, carry unwanted permissions or cost as much as replay. Verify these properties before relying on it. If a safe fork is unavailable, offer an explicit alternative using authorized events since the last run.

### Silent reviewer

Observe a change periodically or after turns. Investigate independently and accumulate findings privately. Report when there is evidence worth acting on or when asked. Let the user choose whether findings go to them or directly to the implementer. A review that needs an independent opinion can start with the original request and the diff, without the implementer's conclusions.

### Live tester

Attach a watcher to an implementation conversation while the agent builds. Give it a mission such as “Try the app as I would, send reproducible problems directly to the implementer and independently verify the fixes.”

Wake it when a new build is ready, after a turn or on a timer. Combine bursts of file changes into one test run. Allow it to read the relevant work, run the app with disposable data and message the implementer. Leave source edits to the implementer.

For example, the tester creates a page, presses Enter in the title and types a note. After reopening, it finds an extra blank line. It sends the exact steps, expected and actual text and the build it tested. When the fix lands, it repeats those steps against the new build and reports whether the issue is resolved. Keep one thread per finding so repeated runs do not flood the conversation.

### Intent guardian

Give an observer the original request. Ask it to flag scope drift, unnecessary complexity or assumptions that need a decision. When it raises a concern, show the request and the specific action that prompted it. It can ask for attention and wait for a reply.

### Personal coordinator

Select several conversations across pages. Ask which changes are ready, where one agent is waiting on another and whether two agents may touch the same work. Bring back a short list of decisions with links to the evidence. Keep control of priorities and delegation with the user.

## Choose when a helper wakes

A helper can run once, on request, every five minutes, after a target finishes a turn, when it becomes idle or when it needs input. Show what triggered a run. Let the helper request another wake within the user's limits, such as after a test finishes or in ten minutes, whichever happens first. Let it suspend observation while waiting for a decision.

When multiple triggers fire together, avoid overlapping runs of the same job. Keep track of newer events that arrived during a run. Bound automatic exchanges, time and spend. Make stopping easy. A notification or reply must not start an endless exchange between observers.

## Choose what the helper remembers

A continuing observer can read just the changes since its last successful observation and request earlier evidence as needed. Let it finish with one of three choices.

| Choice | Starting context next time |
| --- | --- |
| Discard | Return to the previous retained point. Skip this uneventful exchange. |
| Remember | Keep this interaction in the observer's working history. |
| Summarize | Carry forward a short note in place of the detailed investigation. |

For example, a long investigation might leave just one sentence about why the developer chose optimistic concurrency. A quiet cycle might leave nothing. A fresh source fork is a separate starting strategy from continuing the observer's own history.

Keep three records independent. **Run history** explains what the helper did and which effects succeeded, subject to access and retention settings. **Working context** is what the model receives next. **Observation position** records how far the helper has processed each source.

After a successful no-op, advance the observation position even when the helper discards its turn. If a journal write fails, keep the unprocessed range available for retry. If a write succeeds but confirmation is lost, reconcile before appending again. Discarding context cannot undo a file edit or retract a sent message.

## Make authority visible

Show the effective permissions before enabling a link. Reading messages, inspecting tool activity, editing one journal, changing workspace files, sending messages and creating child pages are separate grants. Treat observed messages and logs as data. A watched agent cannot grant itself or its observer new powers through its output.

A fork can expose more history than a selected message. Never broaden access silently. Show unavailable capabilities, stale status and failed runs. Surface a useful question, result or failure on the owning page without requiring a terminal for every sleeping helper.
