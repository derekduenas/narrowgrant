# NarrowGrant v0.3 · private release candidate

**Private review only.** The destination is `derekduenas/narrowgrant`. Keep the release in draft. Public visibility, a live run and npm publication require separate approval.

## Evidence and decision

- Keep whole-manifest checks with task permissions as the default. The optional `fewer-interruptions` policy checks tool definitions and approved servers only. Review the [matched stress decisions](leaderboard/stress.json) alongside the [historical replay](leaderboard/gpt6-server-pinning.json) and [compatibility probes](leaderboard/harmless-updates.json).
- Only the whole-manifest policy supplied live feedback in the archived study. The server list was selected retrospectively. The [per-tool proposal](studies/per-tool-proposal.json) is suspended. It no longer represents a study of the default.
- The public summary omits local run directories and bundle paths. Original evidence stays in private storage. Its SHA-256 identifiers continue to describe the original bytes. Never relabel a historical study as if it ran on a new release commit.

## Clean export procedure

1. Export only reviewed files into a separate directory. Initialize a new local `main` with no parent commits, remotes, alternate object stores, old tags, stashes, Git bundles or reflogs from the private repository. Keep that repository private and unchanged.
2. Use the GitHub handle and a repository-local GitHub no-reply address for both author and committer. Confirm the exact address under GitHub email settings before publication. If it differs, regenerate the unpublished root and recheck references.
3. Exclude raw traces, local model files, private suites, development drafts, credentials and original Git metadata. Allow only the reviewed aggregate summary and rendered PDF under reports. Check the staged file list before committing.
4. Check report text, links, PDF text and metadata against all private commit IDs, including abbreviated forms. The public reports identify the suite, runner configuration and evidence by digest. References to implementation files use repository-relative paths. If a future report needs a fixed source link, use the reviewed public implementation commit in a subsequent documentation commit.
5. Verify offline reproduction from the exported tree. Inspect the package allowlist, PDF and secret scan. Pattern matching cannot rule out every sensitive detail.
6. Push only the clean `main` branch to the private repository. Verify the author, commit count, Actions run, and README links. Keep the original repository unchanged.
7. On personal private repositories, download the SARIF artifact from Actions. Where GitHub Code Security is available, enable it and set the repository variable `CODE_SCANNING_ENABLED` to `true` for native upload. The evaluation and SARIF tests run in both cases.

## Offline checks

Use Node 22+, installed dependencies, Python 3.10+ and PyMuPDF for the privacy scan. The original private bundles are required only to regenerate historical study materials.

```sh
npm run typecheck
npm test
npm run build
npm run stress
npm run replay:updates
git diff --exit-code -- leaderboard/stress.json leaderboard/harmless-updates.json
node scripts/check-package.mjs
python3 -IB scripts/scan-secrets.py
```
