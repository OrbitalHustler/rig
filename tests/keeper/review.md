# Reader verification

## Offline verification

Run `cargo test -p rig-pages --lib summar` for consent, ending selection, citations, late results, restart and measured usage. Run `node --test --test-concurrency=1 desktop/journal*.test.mjs` after building the binaries for manual review, recovery and the desktop. The renderer tests write comparison images to `artifacts/reader`.

## Opt-in model comparison

From the checkout, `node experiments/reader/score.cjs --live` sends [twelve invented histories](../../experiments/reader/cases.cjs) using [the production prompt](../../desktop/summary.cjs). This uses the native Codex sign-in and can consume allowance. No real conversations, page files or shared daemon are involved. Each case tests one result and one human request or absence of one. Inspect the printed lines for unsupported claims beyond the listed forbidden phrases. Treat unavailable responses separately. The measured tokens belong to this experiment, not to a predicted day of use.
