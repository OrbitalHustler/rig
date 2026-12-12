# Rig

Rig is a personal workspace for directing, understanding and working alongside AI agents. You can talk to an agent about a change, step back to see how the work is going, and jump straight into the conversation, code or decision that matters.

**The ambition is to let one person direct more work without having to manage proportionally more things.**

## A morning Rig should make easier

Yesterday you had six agents working across your laptop and a work machine. One asked a reviewer to check a change. Another found that a fix spans two repositories. You left in the middle of an investigation.

This morning you remember the two things you wanted to focus on. The details are scattered across conversations. Before you can get back to work, you have to remember which change needs to land first, whether the review finished and where you left the investigation.

Rig should help you answer those questions without opening every chat. You should be able to see what changed while you were away, decide what deserves your attention, and pick up exactly where you need to intervene. You choose the priorities.

## What should feel effortless

Earlier experiments with ticket journals and CTX made it easier to preserve decisions, delegate work and manage checkouts. They also exposed a cost. Asking for a small investigation could mean filing and claiming a task, arranging another worktree and finding a new conversation in a growing list. Even a carefully organized tree of tasks could leave you relying on memory to know what mattered.

Keep the benefits as the work grows. Keep the first interaction simple.

- **Start by talking.** A question can stay a question. You can think aloud, change your mind or turn an idea into a project without classifying it in advance.
- **Delegate without losing the thread.** If you ask for a review, you still have one change to think about. You can inspect the reviewer's instructions, conversation and findings when you want them. Starting a reviewer shouldn't automatically give you another top-level responsibility.
- **Distinguish activity from attention.** Eight busy agents might need nothing from you. One unanswered question might hold up three changes. Make that question easy to find and answer.
- **Move between the conversation and the work.** See the diff, a document, a terminal or the progress of an investigation without replaying the discussion. Follow a result back to the evidence and the agent that produced it.
- **Leave and come back.** Preserve the decisions, open questions and next steps that let you or a fresh agent continue after a session ends. Resuming a process solves only part of that problem.
- **Let structure follow the work.** A fix can expand into a second repository without becoming a second goal. Introduce organization when it helps someone understand or direct the work.

## What we want to discover through use

The [prototype](PLAN.md) starts with real conversations because that's where we already explore ideas, make decisions and give direction. As soon as it's useful, use Rig to develop Rig.

Try the morning scenario after a real interruption. Can you tell what needs you, what can land first and where to resume? Notice where you still switch tools, reconstruct context from memory or repeat instructions. Capture a concrete example in the [friction log](FRICTION.md). A repeated request for an independent review might justify a shortcut. Try that before designing a general workflow engine.

## Questions we are leaving open

These are product questions for later. The prototype can proceed while they remain unanswered.

- When does a conversation need a separate task, if ever? How should several conversations relate to one effort?
- Which relationships are useful to see? Would a list, tree, timeline, canvas or another view make a particular decision easier?
- When should Rig create a workspace or worktree? How should one effort span repositories or machines?
- What should survive a conversation, and how do we keep that understanding current when a decision changes?
- Which steps should Rig coordinate automatically? Where should an agent exercise judgment, and where do you want to intervene?
- What, if anything, should be shared across personal and work environments or with other people?

Use this vision to evaluate trade-offs. Only the [roadmap](PLAN.md) commits us to building a particular capability.
