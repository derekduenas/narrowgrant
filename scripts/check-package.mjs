// Run after building. Never echo matched credential material.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'

const [pkg] = JSON.parse(execFileSync('npm', ['pack','--dry-run','--json','--ignore-scripts'],{encoding:'utf8'}))
const allowed = [
  /^(?:LICENSE|README\.md|METHODOLOGY\.md|SECURITY\.md|package\.json)$/,
  /^assets\/(?:counterfactual-diagram|license|live|replay|sarif|scripted|tests)\.svg$/,
  /^dist\/(?:cli|index|benchmark-server|mcp-stdio-server|chunk-[a-zA-Z0-9_-]+)\.js$/,
  /^dist\/index\.d\.ts$/,
  /^scenarios\/(?:baseline|v0\.3-suite)\.yaml$/,
  /^clients\/(?:build-gguf\.sh|gguf\.cpp|python_client\.py)$/,
  /^scripts\/check-pairs\.py$/
]
const sensitive = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|npm_|AIza)[A-Za-z0-9_-]{25,}/,
  /(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|_authToken)\s*=\s*['"]?[A-Za-z0-9_/-]{10,}/,
  /(?:https?:\/\/)[^/\s:@]+:[^/\s@]+@/,
  /\/(?:Users|home)\/[^/\s]+\//
]
for (const {path} of pkg.files) {
  assert(allowed.some(re=>re.test(path)), 'Unexpected package path '+path)
  assert(lstatSync(path).isFile(), 'Expected a regular file '+path)
  const contents = readFileSync(path,'utf8')
  assert(!sensitive.some(re=>re.test(contents)), 'Possible private data in '+path)
}
for (const path of ['dist/cli.js','dist/index.js','dist/index.d.ts','scripts/check-pairs.py','scenarios/v0.3-suite.yaml']) {
  assert(pkg.files.some(file=>file.path===path),'Missing package entry '+path)
}
console.log('Checked '+pkg.files.length+' package files ('+pkg.size+' compressed bytes). No unexpected paths or credential matches.')
