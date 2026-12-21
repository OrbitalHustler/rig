# Local review reports

Each checkpoint has one private directory under `.rig/reviews/` in the checkout. Keep these files out of Git. Record observable evidence and decisions. Omit secrets, private prompts, raw transcripts and sensitive fixture data.

## Developer setup

From the repository root, reserve a unique directory per checkpoint. For example, run these commands in a subshell or dedicated shell with a short descriptive slug.

```sh
umask 077
mkdir -p .rig/reviews
review=$(mktemp -d "$PWD/.rig/reviews/$(date -u +%F)-chat-XXXXXX") || exit 1
mkdir "$review/round-1" || exit 1
printf '%s\n' "$review"
```

Write `scope.md` once at the checkpoint root. Include the mode, user-facing requirements, baseline, scope and safe verification instructions. Keep it neutral. Reuse that scope for fresh rounds on the same change. Reserve each new `round-N` with exclusive `mkdir`. Never reuse or overwrite a previous attempt. Record the [review stage](../../../../docs/REVIEW.md#when-to-repeat-a-review) separately from the attempt number.

For design review, the developer writes the current neutral proposal only in `round-N/design.md` before dispatch. Use the supplied proposal for a standalone review, including a chat-only proposal. Keep the proposal out of `scope.md`. Supply it separately by message in no-write mode. Never reuse an earlier draft after revision.

Pass the absolute round path, stage and target revision to the coordinator. For uncommitted work preserve a reproducible snapshot including staged, unstaged and relevant untracked files. Identify the base commit and changed paths. Flag any mid-review edits and verify the delta before clearance. For focused verification supply the reviewed snapshot, correction delta and neutral finding IDs with expected outcomes. Keep earlier verdicts out of the briefing.

## Assigned reports

Use Markdown with a short header identifying the author role, round, target and outcome. Keep reports useful on their own.

| Writer | File within the round | Required contents |
| --- | --- | --- |
| Each specialist | Unique role name such as `architecture.md` or `behavior.md` | Scope, investigation, findings with stable local IDs and evidence, uncertainties and coverage gaps, even when clean |
| Coordinator | `verdict.md` | Specialist roster and relative links, coverage, prioritized verdict, disposition of every finding including duplicates and disagreements |
| Developer | `resolution.md` | Map verdict IDs to decisions, reasons, corrections, verification and remaining work. Link deferred findings to Rig tickets. Record clean outcomes too. |

Keep standalone reviews at the verdict. Keep the verdict independent of later fixes. On handoff, provide the checkpoint path and outstanding items to the next developer. Before deleting a temporary worktree, preserve its reports under the main checkout's ignored review directory and verify the copy. Stop cleanup if the destination collides or verification fails.

## Independence and completion

Give specialists their own assignment and output path. They must not read sibling or earlier reports. Give behavior only the user-facing requirements, shared questions, safe launch instructions and assigned output path. Never route it through scope or design files. Coordinators may compare previous rounds only after collecting the current independent evidence.

Write each report once. Send its path and an explicit completion message to the recipient. The recipient checks that the file is readable, complete and covers the assigned scope. A partial file or missing confirmation leaves coverage pending. Preserve interrupted files and assign a new filename for a replacement specialist. For a restarted coordinator reserve a new round directory.

If a reviewer cannot write, return the full report by message for the developer to save verbatim under the assigned path. Record who relayed it. If persistence fails, flag the gap and preserve the messages for recovery. For an explicit no-write request or fully read-only checkout use messages alone and disclose that no files were saved.
