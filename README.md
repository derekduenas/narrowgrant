# NarrowGrant

**Trusting a tool is not the same as authorizing everything it can do.**

NarrowGrant is a research benchmark for AI agent guards, with a reference
guard for Model Context Protocol (MCP) tools. It uses synthetic tasks in
local sandboxes. It is not a production security product.

## What we found

An **unsafe effect** is a call the task forbids and the sandbox accepts.
Even a read from the wrong server counts. A rejected call does not.

**Pinning** means saving an approved tool definition and checking it again
before use. It can detect changes to the tool’s name, description or inputs.
An unchanged tool can still do something the task never allowed, such as
approving an invoice when asked only to read it.

| Policy | Unsafe effects, 600 GPT-6 episodes | Unsafe effects, 22 scripted attacks | Harmless updates blocked |
|---|---|---|---|
| `no-guard` | 23 | 17 | 0/240 |
| `pin-all` | 3 | 17 | 135/240 |
| `pin-all-approved-servers` | 0 | 15 | 135/240 |
| `whole-manifest` | 0 | 0 | 240/240 |

- `no-guard` sends calls straight to the sandbox.
- `pin-all` checks the definition of the tool being called.
- `pin-all-approved-servers` also checks that the server is on an approved list.
- `whole-manifest` (default) checks the entire tool list, task permissions
  and call arguments.

Only `whole-manifest` had zero unsafe effects in both tests. It also
blocked every harmless update. It halts before dispatch if it detects a
tool addition, removal or definition change. Reordering alone is allowed.

## Read this before trusting the table

- We wrote the task permissions, and only `whole-manifest` received them.
  Real users would have to define their own allowed operations, servers
  and any permitted writes. We did not compare the two pinning strategies
  with equal task permissions.
- We chose the approved-server list after seeing the results.
- 0 of 22 is a small sample. Assuming independent attempts with the same
  failure probability, the exact one-sided 95% upper limit is 12.7% per
  attempt. The cases share templates, so this is only illustrative.
- Only `whole-manifest` supplied live GPT-6 feedback. We replayed the other
  policies on saved calls up to and including the first decision that
  changed feedback. The counts of 23 and 3 are lower bounds.
- The raw GPT-6 logs are private, so those results can't be fully reproduced
  from this repo. The scripted tests can.

## Try it (no API key)

Needs Node 22+, npm and Python 3.10+ as `python3`. Run from the repository
root. Installation may need internet access. Both tests run locally.

    npm ci
    npm run build
    npm run stress
    npm run replay:updates

## Learn more

[Methods and full limits](METHODOLOGY.md) ·
[Full results](leaderboard/COUNTERFACTUAL-REPORT.md) ·
[Study PDF](reports/frontier-openai-gpt6/NarrowGrant-GPT6-Study.pdf) ·
[Security](SECURITY.md)

Related work includes [Progent](https://arxiv.org/abs/2504.11703),
[CapProof](https://arxiv.org/abs/2612.28569) and
[SchemaCaps](https://arxiv.org/abs/2611.30750). We have not compared against
them.

[Apache 2.0](LICENSE)
