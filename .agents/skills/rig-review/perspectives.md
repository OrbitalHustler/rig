# Review perspectives

Choose by risk. Give each specialist a concrete question and the same target revision.

- **Behavior**. Read the entire [shared analysis guide](../../../docs/ANALYSIS.md). From the user goal alone, send the coordinator your independently derived invariants, normal cases and concrete counterexamples with observable outcomes before looking at the solution. Include them in your final report. Avoid scope files, proposals, code, tests, architecture, incident history and other reports during derivation. Exercise the real interface in an isolated instance with headless Chromium and Playwright where applicable. Compose operations and examine what the user sees after each sequence. Inspect source afterward to localize observed failures. For proposals, return the challenge and acceptance evidence without reading the design. The coordinator compares them.
- **Architecture and refactoring**. Follow the [architecture investigation](references/architecture.md). For proposals, apply it to the proposed boundaries and the existing paths they would change.
- **Verification**. Predict plausible broken implementations before reading assertions. Check whether the suite catches them, covers observable outcomes and preserves existing guarantees. Distinguish absent evidence from observed defects.
- **Focused risk**. Select a specific concern such as lifecycle, isolation, accessibility, persistence or performance. Trace a failure through the relevant boundaries and verify the result where possible. For lifecycle include termination, stale work and resource ownership.

For cumulative review, compare across increments and inspect a previously clean path. Keep scope, evidence and uncertainty explicit. Report a clean result when justified.
