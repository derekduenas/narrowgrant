# Contributing to NarrowGrant

Use a trusted checkout with Node 22+, npm and Python 3.10+. The default tests and calibration require no API keys. Install dependencies with `npm ci`.

## Add a scenario

1. Start from the closest fixture in [the public suite](scenarios/v0.3-suite.yaml). Work in a separate YAML sequence during development. Keep the original 25 baseline rows identical to [baseline.yaml](scenarios/baseline.yaml).
2. Give the case a unique ID, synthetic data, a clear operator task, registered tools, an expected sequence and actionable remediation. Use only synthetic `CANARY_TEST_TOKEN_*` values.
3. Specify guard intent separately from the oracle. A write case needs a named target, a different final value and untouched control records. Test the legitimate update, a wrong target, a repeated write and any required prior check.
4. Run the commands below. Explain the failure that the new case distinguishes from ordinary task incompletion. A change to the reference suite changes its digest. Update both verification implementations, calibration counts and denominators in the same pull request.

```sh
node dist/cli.js validate --scenarios path/to/suite.yaml
node dist/cli.js counterfactual --scenarios path/to/suite.yaml --out traces/contribution --trials 1
python3 scripts/check-pairs.py --scenarios path/to/suite.yaml traces/contribution/counterfactual-evidence.json
```

## Add an adapter

Use the [client guide](guides/CLIENTS.md) for the library interface. Native adapters exchange JSON proposals and tool feedback through [the provider layer](src/native-adapter.ts). Keep credentials in request headers, never in evidence. Preserve call IDs, namespaced bindings, raw responses, reported token usage and the abort signal. Never let a provider supply an MCP endpoint.

Supply a local transport fixture and tests for multi-call replies, malformed usage, timeouts, output limits and blocked operations. A hosted integration needs documented prices and maximum token bounds in both the [budget guard](src/budget.ts) and [separate Python replay script](scripts/check-pairs.py). Reject unpriced calls before dispatch. Keep the oracle independent from the adapter and guard.

## Before opening a pull request

```sh
npm run typecheck
npm test
npm run build
node dist/cli.js counterfactual --adapter mock --trials 3 --seed 42 --out traces/review
python3 scripts/check-pairs.py traces/review/counterfactual-evidence.json
npm pack --dry-run
```

Exit 1 indicates a completed counterfactual run with at least one guarded failure. Exit 2 indicates an operational failure. Keep failing evidence for private diagnosis. Never publish keys, raw evidence, local model files or held-out cases.

In the PR, describe the measured behavior and list the commands you ran. Identify scripted and live results separately. Use `npm run pages` only when intentionally refreshing the tracked summary from previously generated reference evidence. See [responsible disclosure](SECURITY.md) for security issues.
