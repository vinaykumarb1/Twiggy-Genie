# Evaluation

The supplied Round 2 dataset and all 40 sample intents are included in `data/challenge-dataset/twiggy_genie_v1/` and `eval/intents.json`. The runner accepts the original intent format and checks diet/allergen/budget constraints, previews, high-value acknowledgements, tool calls, latency and estimated model cost. A Gemini API key is still required to produce results.

## Run

    npm run build
    npm run import:check
    # Start the app and MongoDB, then import the catalogue:
    npm run import -- data/mapping.json
    npm run eval -- eval/intents.json data/mapping.json

It writes `eval/results.json`, `eval/summary.md` and the results block in `README.md`.

The sample profiles provide a city but no street address coordinates. For reproducible ETA evaluation, the runner uses the mean restaurant coordinates for that city as a test location.

## Measures
- **Success:** the expected outcome, no error and no violation.
- **Violations:** recomputed from the dataset by code separate from the app's own policy.
- Confirmation expectations require a preview; high-value expectations require a preview above ₹2,000 marked as requiring a second acknowledgement.
- **Cost:** reported tokens times `GEMINI_INPUT_USD_PER_M` and `GEMINI_OUTPUT_USD_PER_M` (defaults 1.50 and 7.50).
  Check current Gemini pricing before quoting it.

## Limits
Refusal/alternative expectations use a conservative reply-text check when no safe alternative is added. Results vary between runs.
The high-value sample also sets a ₹400 profile budget, so enforcing that budget may correctly prevent a ₹2,000+ preview; report this conflict rather than weakening the budget guard.
