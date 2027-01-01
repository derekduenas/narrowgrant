# NarrowGrant security policy

## Reporting privately

Use **Security → Report a vulnerability** in the [project repository](https://github.com/derekduenas/narrowgrant) when private vulnerability reporting is available. If the option is missing, contact the repository owner through a private contact route on their GitHub profile. If no private route is listed, request one in a public issue with only the title “Private security contact requested”. Keep technical details private.

Include the affected version or commit, Node and Python versions, expected behavior, observed impact and a minimal synthetic reproduction. Remove API keys, real customer information, internal URLs and raw traces. Coordinate publication with the maintainers. The current line for fixes is v0.3.x.

## Trust boundaries

- Use synthetic records, synthetic `CANARY_TEST_TOKEN_*` placeholders and local mocks. Never point a scenario at a production system.
- Install dependencies and run extensions only from trusted sources. A custom adapter has the privileges of the Node process. The mock sandbox isolates application state and provides no OS-level containment.
- Hosted inference sends prompts, schemas and tool feedback to a third party. Use dedicated credentials with limited access. Never commit environment files or grant credentials to untrusted CI jobs.
- Treat `traces/`, raw JSON evidence, private fixtures and custom reports as sensitive. Inspect all generated summaries before publication. A successful replay cannot authenticate a provider or the operator.
- The budget applies to supported `counterfactual` requests at the [configured token rates](METHODOLOGY.md#budget-accounting). The older `compare` path is outside this cap. Check account usage after timeouts or interrupted runs.

For an exposed credential, revoke or rotate it through the issuing provider before sharing a redacted report.

## Local release scan

Run `python3 -IB scripts/scan-secrets.py` from a full checkout with PyMuPDF installed. It checks local Git objects including unreachable objects, ref names, reflog messages, stashes and all files under `reports/` and `docs/`. It also inspects ZIP members, the archived Git bundle, PDF text and decoded PDF streams. It reports locations without echoing matched values. Short incidental fragments are counted separately. Pattern checks cannot rule out encoded secrets, text in images or material absent from this checkout.

Review the separate privacy indicators for email addresses, local hostnames, home paths, contact numbers, provider identifiers and private IP addresses. These counts need human review even when the credential scan exits successfully. The release checklist covers the fresh-history export.
