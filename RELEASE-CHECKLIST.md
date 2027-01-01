# NarrowGrant release checklist

[NarrowGrant v0.3.0](https://github.com/derekduenas/narrowgrant/releases/tag/v0.3.0) is public. Use this checklist for subsequent releases.

## Before tagging

- Review the diff, commit identities and package contents. Exclude credentials, personal paths, private scenarios, raw traces and model files. Check the PDF and aggregate reports for private data.
- Compare the [stress test](leaderboard/stress.json), [historical replay](leaderboard/gpt6-server-pinning.json) and [harmless updates](leaderboard/harmless-updates.json) with the previous release. Keep historical evidence hashes and attribution intact.
- Check that README, reports and terminal output agree on [policy IDs](src/pin-all.ts). Only `whole-manifest` supplied live feedback in the archived study. The approved servers were selected retrospectively. The [proposed study](studies/per-tool-proposal.json) remains on hold.
- Verify the README links, GitHub Actions and SARIF upload on the release commit. Check the [security reporting instructions](SECURITY.md). Review dependency advisories and document any remaining limitations.

## Local checks

Use Node 22+, npm, Python 3.10+ and PyMuPDF for the privacy scan. Dependency installation and npm audit may need network access. The benchmark checks below use local fixtures.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run stress
npm run replay:updates
git diff --exit-code -- leaderboard/stress.json leaderboard/harmless-updates.json
node scripts/check-package.mjs
python3 -IB scripts/scan-secrets.py
npm audit
```

Keep the GitHub release in draft until approved. npm publication and paid studies are separate decisions.
