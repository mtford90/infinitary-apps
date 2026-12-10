# Approved bounded JSON results in `secrets-use-ended`

From INFI-12 (grounded in SCR-214, captain choice "Start the API results task"): a Secrets-protected command requested with `--result json` (and optional `--max-bytes`, default 64 KiB, max 256 KiB) now returns its validated JSON output on the receipt and in the `secrets-use-ended` wake after exit 0.

- Home: `DELIVERY_WORDS["secrets-use-ended"]` in `src/core/orchestrator/deliveryWakes.ts`.
- Change: appends the approved JSON result block when `receipt.result` is present, or one sentence naming why output was withheld (`too-large`, `invalid-json`, or `secret-detected`) when `receipt.resultError` is set.
- Fixed context cost: 0 tokens (the crewmate's fixed prompt is unchanged; `--result` and `--max-bytes` are documented in `infinitary-secrets-axi` help).
