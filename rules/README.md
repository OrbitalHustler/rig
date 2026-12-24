# What needs attention?

See watches conversations and accepts Done and Undo. It sends nothing.
Core routes each input to one Rig conversation and serializes decisions.
The dashboard and command both use the same view.

## One call

1. Core loads that conversation’s live `Rows` and supplies Unix seconds.
2. Use `rows.observe(id, input, now)` for listener facts and `rows.act(id, history, click, now)` for Window actions. Both use the same row decisions. Save returned journal changes with the causing event.
3. On `Changed`, Core commits the updated rows with author, cause and previous values. `Unchanged` and `Stale` need no write.
4. `rows.view(now)` derives state, reason, section, goal and watch status. Refresh on changes and time boundaries. A deadline needs no write.

## Teams

Core owns the graph, waits, inbox and receipts in SQLite. The [team rules](src/team.rs) take facts from the current transaction. `check_pilot` follows parent IDs to reject cycles and require consent for reassignment. `wait_cycle` checks proposed waits. Neither keeps a second graph.

[Rows](src/lib.rs) distinguishes historical results from fresh attention. A held turn still needs a person to resume it. `State::can_progress` accounts for permits, sleep and work in flight. `Rows::delivery_block` gives the reason automatic delivery must wait. Core decides whose mail is eligible and claims it in the transaction. Act uses `Evidence::record` to reconcile late proof without reopening a settled delivery.

## Dashboard

[Core](../desktop/src/conversations/see/view.rs) supplies `Details` in tree order. [Dashboard::push](src/dashboard.rs) counts bound conversations, including quiet ones, and uses `Rows::dashboard` for visible rows. Personal requests can change placement while the activity and watched targets still show a wait. Pending mail on a held conversation needs attention even after Done.

Core checks the displayed turn, watch and history in the write transaction. Stale rows retain their reason without offering actions. Undo expires 24 hours after Done.

## Checks

Run `cargo test -p rig-rules` for observation and action rules, generated [history](src/history.rs) types and the [preview fixtures](../desktop/dashboard/README.md). Preview examples supply synthetic facts to the same row projection. Extra question counts and secondary cards are display examples.

The [randomized Core tests](../desktop/src/conversations/together/tests/lives.rs) exercise real SQLite state across restarts. Run both lengths with `cargo test -p rig-pages --lib together::tests::lives -- --include-ignored`.
