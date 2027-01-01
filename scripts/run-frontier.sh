#!/usr/bin/env bash
# One serial budget for all providers, including their sanity passes.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
remaining=${NARROWGRANT_MAX_USD:-15}
providers=()
mode=live
usage() { echo "Usage: $0 [openai|openai-gpt6|openai-snapshots|anthropic|gemini|--dry-run]" >&2; exit 2; }
if [[ $# -gt 1 ]]; then usage; fi
case "${1:-}" in
  --dry-run) mode=fixture; providers=(anthropic openai gemini) ;;
  openai-gpt6) exec node --import tsx scripts/run-gpt6.ts --max-usd "${NARROWGRANT_MAX_USD:-2.00}" --approve-study "${NARROWGRANT_APPROVED_STUDY:-}" ;;
  openai-snapshots)
    providers=(openai:gpt-5.4-2026-03-05 openai:gpt-5.4-mini-2026-03-17 openai:gpt-5.4-nano-2026-03-17) ;;
  openai|anthropic|gemini) providers=("$1") ;;
  '') [[ -z "${ANTHROPIC_API_KEY:-}" ]] || providers+=(anthropic)
      [[ -z "${OPENAI_API_KEY:-}" ]] || providers+=(openai)
      [[ -z "${GEMINI_API_KEY:-}" ]] || providers+=(gemini) ;;
  *) usage ;;
esac
if [[ ${#providers[@]} == 0 ]]; then
  echo 'Set ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY, or use --dry-run.' >&2
  exit 2
fi
command -v python3 >/dev/null
npm run build
mkdir -p traces
run_dir=$(mktemp -d traces/frontier.XXXXXXXX)
echo "Mode $mode · providers ${providers[*]} · shared USD cap $remaining · private output $run_dir"
full=()
result=0
for repetitions in 1 3; do
  for target in "${providers[@]}"; do
    provider=${target%%:*}
    out="$run_dir/${target/:/-}-$repetitions"
    args=(--adapter "$provider" --scenarios scenarios/v0.3-suite.yaml --seed 42 --trials "$repetitions" --out "$out" --max-usd "$remaining")
    if [[ "$target" == *:* ]]; then args+=(--model "${target#*:}"); fi
    if [[ "$mode" == fixture ]]; then args+=(--dry-run); fi
    echo "Running $target · repetitions $repetitions · remaining USD $remaining"
    code=0
    node dist/cli.js counterfactual "${args[@]}" || code=$?
    # A policy failure is a valid measured result. Operational errors end the entire batch.
    if [[ "$code" -gt 1 ]]; then
      echo "Stopped. Prior bundles remain in $run_dir. Check usage before starting a new budget." >&2
      exit "$code"
    fi
    evidence="$out/counterfactual-evidence.json"
    python3 scripts/check-pairs.py "$evidence"
    remaining=$(node --input-type=module - "$evidence" <<'JS'
import {readFileSync} from 'node:fs'
const {usage:u}=JSON.parse(readFileSync(process.argv[2],'utf8'))
const usd=n=>{
  if (!Number.isSafeInteger(n)||n<0) throw Error('Invalid USD accounting')
  const digits=String(n).padStart(10,'0')
  return digits.slice(0,-9)+'.'+digits.slice(-9)
}
console.error('Verified '+u.turns+' turns · '+u.inputTokens+' input + '+u.outputTokens+' output = '+
  (u.inputTokens+u.outputTokens)+' reported tokens · USD '+usd(u.spentNanoUSD)+' at standard rates')
console.log(usd(u.remainingNanoUSD))
JS
)
    if [[ "$repetitions" == 3 ]]; then
      full+=("$evidence")
      if [[ "$code" == 1 ]]; then result=1; fi
    fi
  done
  echo "Completed phase $repetitions · remaining USD $remaining"
done
if [[ "$mode" == live ]]; then
  node --import tsx src/pages.ts --publish "${full[@]}"
else
  echo 'Offline rehearsal complete. Published scores unchanged.'
fi
exit "$result"
