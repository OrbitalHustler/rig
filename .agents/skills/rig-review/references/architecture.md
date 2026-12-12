# Architecture and refactoring investigation

Review the resulting component against all its current requirements. Look beyond the diff wherever the change depends on an existing rule or introduces another way of doing the same work.

## Investigate before recommending a refactor

1. **Trace ownership.** Follow a changed operation from its callers through the code that owns each decision, state transition and side effect. Check at least one relevant failure or interruption path. Compare the actual boundaries with the [architecture map](../../../../docs/ARCHITECTURE.md).
2. **Search the repository.** Use targeted searches for the same decision expressed elsewhere. Try domain terms, status values, error messages and operations as well as symbol names. Inspect promising matches in production code, tests, helpers and fixtures. Determine whether they must change together or merely look alike.
3. **Reconsider boundaries.** Look for a function making several independent decisions, a responsibility with its own lifecycle that deserves a module, or one rule scattered across callers. Check for derived state kept in sync by hand. Name the responsibility that would move and who would own it.
4. **Compare a simpler design.** Given today's requirements, how would you design this component from scratch? Compare that alternative with the current design and the smallest local correction. Account for behavior, failure handling, migration risk and verification. Keep existing code when the alternative adds more coordination than it removes.
5. **Look for removal.** Check whether the change makes a branch, workaround, dependency, option, state copy or test setup obsolete. Before recommending deletion, identify callers and the guarantee that must survive. Similar tests may protect different boundaries.

## Return evidence even when the design holds

Briefly name the owners and callers inspected, what you searched for and where, and one concrete simplification or deletion considered. Explain what it would improve or why you ruled it out. Flag unexamined paths. A clean review needs no proposed change.

For each finding, cite locations, show a concrete cost or failure, identify the smallest correction, say what disappears or becomes easier, and specify how to verify preserved behavior. Apply the [review priorities](../../../../docs/REVIEW.md#decide-what-must-change).

If a change adds a third implementation of a rule, include the earlier two in the analysis. Consolidation can be required when the change creates or worsens a demonstrated problem. Keep unrelated debt and speculative improvements optional.
