# Review perspectives

Choose by risk. Give each specialist a concrete question and the same target revision.

- **Behavior**. Begin with the user goal and launch instructions alone. Write down independent scenarios before reading tests, code, architecture, incident history or other reviews. Exercise the real interface in an isolated instance with headless Chromium and Playwright where applicable. Compose operations and examine what the user sees after each sequence. Inspect source afterward to localize observed failures. For proposals, walk normal and interrupted journeys and define acceptance evidence.
- **Architecture**. Read the surrounding owners and callers. Reconstruct the simplest design for all current requirements. Identify duplicated decisions, invalid states, accidental coupling, obsolete mechanisms and drift from the documented boundaries. Demonstrate concrete costs.
- **Verification**. Predict plausible broken implementations before reading assertions. Check whether the suite catches them, covers observable outcomes and preserves existing guarantees. Distinguish absent evidence from observed defects.
- **Focused risk**. Select a specific concern such as lifecycle, isolation, accessibility, persistence or performance. Trace a failure through the relevant boundaries and verify the result where possible. For lifecycle include termination, stale work and resource ownership.

For cumulative review, compare across increments and inspect a previously clean path. Keep scope, evidence and uncertainty explicit. Report a clean result when justified.
