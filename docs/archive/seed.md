Here's the summary of the tech and library choices.

Core idea: use ACP (Agent Client Protocol)

ACP is the standard way for an app to talk to coding agents, created by Zed. It's how Zed runs Claude Code and Codex in its own chat panel.
Rust crate: agent-client-protocol, the official SDK. Your app is the ACP client.
Claude Code and Codex connect through adapter processes: npx @zed-industries/claude-agent-acp and npx @zed-industries/codex-acp. Gemini, Copilot, Cursor and others speak ACP natively.
You get one set of events (messages, tool calls, plans, permission requests) whichever agent runs, so adding an agent is mostly a config change.
Reference projects: acp-cli (a small headless client) and adk-acp (wraps ACP agents as tools, useful if you build an orchestrator).

Alternative: wrap the CLIs directly

unified-agent-sdk, nucel-agent-sdk, claude-wrapper + codex-wrapper.
All are young, 0.x and single-maintainer. Use them as references or pin versions.

Auto mode

The UI library doesn't give you this. You get it in two ways:
Session modes: the agent lists its modes and your client switches between them. Claude's are default, accept edits, plan and bypass permissions.
Your own policy: your backend answers permission requests itself (approve everything, approve by rule, or ask the user).
It's still unconfirmed whether the adapter exposes Claude Code's newer classifier-based auto mode.

Chat UI

There's no ready-made chat library. Zed's UI is built on GPUI, so you can't embed it, only copy the idea.
Terminal option: ratatui with ratkit or agent-core-tui.
Web option, the one you leaned toward: a plain HTML/JS chat, or React with assistant-ui if you want polish fast. You map ACP events to its message format yourself.

Architecture for your task → step → chat app

Browser (HTML/JS chat)  ⇅ WebSocket
Rust backend (axum + agent-client-protocol)  ⇅ stdio JSON-RPC
claude-agent-acp / codex-acp  (one process per active chat)
Clicking a step starts or reuses an adapter, opens a session in the task's folder and stores the session ID on the step.
Updates stream to the browser. Permission requests show up as Approve / Deny buttons.
To come back to a step, reload the session by ID if the agent supports it. Also keep the messages in your own database.

Things to plan for

Each chat is a Node process, so you need a limit and cleanup for idle sessions.
Two chats in the same repo can overwrite each other's edits. Give each task its own git worktree.
Auth uses the user's local Claude Code / Codex login. That's easy for a local app and harder on a shared server.

Two corrections from when I checked the crate just now

agent-client-protocol is now at 5.9, not 2.x. It also has an opt-in protocol v2 in preview.
Permission handlers run inside the connection's dispatch loop. Don't wait for the user's click inside the handler, or the connection deadlocks. Spawn a task that waits for the answer and then responds. The crate's yolo_one_shot_client example is a good starting point.

Suggested first spike: an axum server that starts claude-agent-acp, sends one prompt and streams the updates to a bare HTML page over a WebSocket.

It's still unconfirmed whether the adapter exposes Claude Code's newer classifier-based auto mode.

please check. t3 codes somehow has auto mode

You stopped Claude’s response

so it should eb doable i mean from using the sdk ?

Yes, it works, and you don't need anything special. The Claude ACP adapter already exposes auto mode, so your Rust app can turn it on with agent-client-protocol.

What I confirmed

Someone probed version 0.61.0 of the adapter over ACP. Its session/new response lists auto first among the modes, followed by default (Manual), acceptEdits, plan, dontAsk and bypassPermissions.
github
The adapter's own code tracks currentModeId with values such as auto, default and bypassPermissions. It also filters the options to what the session currently advertises, since a model like Haiku might not support auto mode.
docsearch.algolia.com
The adapter is built on the Claude Agent SDK (TypeScript). So whether you say "the SDK" or "the adapter", it's the same engine underneath.
docsearch.algolia.com

What you'd do in Rust

Create the session.
Read the modes in the NewSessionResponse and check that auto is in the list.
Send SetSessionModeRequest with "auto". You can also show a mode dropdown in your UI.

Two gotchas

Set the mode explicitly for each session. An open issue (#607) on the adapter reports that permissions.defaultMode: "auto" in settings.json has no effect through the adapter.
github
The npm package moved. Current docs use npx -y @agentclientprotocol/claude-agent-acp, not the old @zed-industries/... name from your earlier conversation.
docs.openhands.dev

Auto mode doesn't remove permission requests entirely. When the classifier blocks something, Claude usually tries a safer route or asks you directly. If it gets three blocks in a row, or twenty in a session, it falls back to manual. Your UI still needs the Approve / Deny path.
claude

How T3 Code does it: it doesn't use ACP. It gives each provider its own adapter and converts that provider's native output into a common set of events for its interface. It also deliberately keeps provider-specific models, thinking levels, permission classifiers and tools visible. So T3 Code built its own version of the layer that ACP gives you for free. Its repo (pingdotgg/t3code, MIT) is still a good UI reference.
flaviocopes
flaviocopes

"Each chat is a Node process, so you need a limit and cleanup for idle sessions." explain that part

The adapter isn't a library inside your Rust binary. It's a separate program: npx @agentclientprotocol/claude-agent-acp starts a Node.js process, and your backend talks to it over stdin/stdout. Under the hood, the Claude Agent SDK in that process also starts the Claude Code CLI as its own child process. So an active chat means real OS processes running on your machine.

Why that matters

Each of those processes uses memory, roughly a few hundred MB together, even when the chat is just sitting there. Your UI makes chats cheap to open: click a step and a chat starts. If you open chats on 15 steps over an afternoon and never close them, you have 15 sets of processes eating RAM for nothing.

What "a limit and cleanup" means in practice

Cap how many run at once. For example, at most 4 live sessions. If you click a 5th step, you either queue it or close the least recently used idle one.
Kill idle sessions. If a chat hasn't had activity for, say, 10 minutes and isn't mid-turn, shut its process down.
Make closing cheap to undo. Save the session ID and the messages in your own database. When you reopen that step, show the history right away from the database, and only start a process again when the user sends a new message. Then resume the conversation with ACP's session/load, which Claude Code supports.
Don't leave orphans. If your Rust server crashes or you Ctrl-C it, the Node processes can keep running. Start them in their own process group, or use kill_on_drop in tokio, and kill them all on shutdown.
Handle crashes. If a process dies unexpectedly, mark the chat "disconnected" in the UI and let the user resume it.

A nuance: ACP lets one connection host several sessions, so you could run one adapter process and open many sessions on it, instead of one process per chat. That reduces the Node overhead. Each Claude session still has its own Claude Code work going on underneath, though, so you still want the cap and idle cleanup either way. A good start is one process per chat because it's simpler to reason about: a crash only takes down one chat, and killing a process closes exactly one chat. Optimize later if it matters.

For a local app where you're the only user, this is a small "session manager" struct in your backend. It isn't a big deal, but it's worth designing in from the start rather than bolting on.
