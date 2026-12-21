# Review perspectives

Include the [contract and blocking bar](../../../AGENTS.md#supported-use-contract) verbatim in every brief. State that removing an out-of-scope protection with its tests is intended and is not a weakened check.

- **Behavior**. Use the [analysis guide](../../../docs/ANALYSIS.md) to derive guarantees and counterexamples from supported user actions alone. Send the challenge before reading code, tests, history or other reports. For design, stop there. For implementation, exercise the isolated interface with headless Chromium and Playwright where applicable, then inspect code.
- **Architecture and refactoring**. Follow the [architecture investigation](references/architecture.md). For proposals, apply it to the proposed boundaries and the existing paths they would change.
- **Verification**. Predict plausible broken implementations before reading assertions. Check whether the suite catches them, covers observable outcomes and preserves existing guarantees. Distinguish absent evidence from observed defects.
- **Focused risk**. Trace one supported failure to the visible result. For lifecycle include termination, stale work and resource ownership.

For cumulative review, compare across increments and inspect a previously clean path. Keep scope, evidence and uncertainty explicit. Report a clean result when justified.
