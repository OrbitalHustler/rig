# What must remain true?

An invariant is a promise that holds across every allowed operation. State it in terms someone could observe. A mechanism such as a directory lock is a candidate way to keep that promise.

The developer and the independent behavior reviewer each read this whole guide and derive their own answers from the user goal. Share the questions. Keep the answers separate until review.

## Look for counterexamples

Scan every category. Pursue those that could change the design or reveal a material failure. Include any relevant risk missing from the table.

| Category | Question | Try to break it |
| --- | --- | --- |
| Ownership and containment | What can each actor affect, including indirect effects? | Use equal, aliased, nested and disjoint resources. Reverse the creation and cleanup order. |
| Authority and identity | Which actor, object and version does a decision authorize? | Replay an old approval after replacement or switch modes from a second client. |
| Lifecycle and concurrency | What must survive interruption? When must effects stop? | Delay a callback across cancellation, retry and a later turn. |
| Delivery and recovery | What can the user infer if confirmation never arrives? | Disconnect after acceptance, then reconnect or retry. Check for both loss and duplication. |
| Presentation and history | Does the visible result still agree with what happened? | Reload, switch views and inspect earlier outcomes after new work completes. |
| Capacity and isolation | What bounds resource use and limits the impact on unrelated work? | Stall a consumer or exhaust a limit while another operation should progress. |

For each material guarantee, identify the actors and starting state, the shortest sequence that could violate it, and the observable result that would distinguish success from failure. Include an ordinary allowed case so a design cannot pass by refusing everything. Label assumptions and unresolved product choices explicitly.

## Example of a stronger guarantee

Two processes locking different directories can still interfere. If one removes its entire temporary tree on exit, a second process can lose files in a retained directory beneath it. The promise is that cleanup preserves another instance's retained data. Check that the unsafe arrangement is prevented or the files survive, and that independent siblings still work.

## Extend the analysis

Add a reusable question and a distinguishing scenario here when a new failure exposes a missing category. Keep product decisions in the architecture map, incident evidence in the roadmap and role-specific instructions in the skills. Both roles consume the complete table without maintaining their own lists.
