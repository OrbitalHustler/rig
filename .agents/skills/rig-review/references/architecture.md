# Architecture and refactoring investigation

Include the [contract and blocking bar](../../../../AGENTS.md#supported-use-contract) verbatim in every brief. State that removing an out-of-scope protection with its tests is intended and is not a weakened check.

## Investigate before recommending a refactor

1. **Trace ownership.** Follow a changed operation from its callers through the code that owns each decision, state transition and side effect. Check at least one relevant failure or interruption path. Compare the actual boundaries with the [architecture map](../../../../docs/ARCHITECTURE.md).
2. **Search the repository.** Find other expressions of the same decision in production code, tests and fixtures. Determine which must change together.
3. **Reconsider boundaries.** Look for a function making several independent decisions, a responsibility with its own lifecycle that deserves a module, or one rule scattered across callers. Check for derived state kept in sync by hand. Name the responsibility that would move and who would own it.
4. **Compare a simpler design.** Weigh the smallest correction against simplifying the boundary. Consider supported behavior, failures and verification.
5. **Look for removal.** Check whether the change makes a branch, workaround, dependency, option, state copy or test setup obsolete. Before recommending deletion, identify callers and the guarantee that must survive. Similar tests may protect different boundaries.

## Return evidence even when the design holds

Briefly name the owners and callers inspected, what you searched for and where, and one concrete simplification or deletion considered. Explain what it would improve or why you ruled it out. Flag unexamined paths. A clean review needs no proposed change.

For each finding, cite locations, show a concrete cost or failure, identify the smallest correction, say what disappears or becomes easier, and specify how to verify preserved behavior. Apply the [review priorities](../../../../docs/REVIEW.md#decide-what-must-change).
