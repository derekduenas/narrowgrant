#!/usr/bin/env node
import { reviewTool } from './review-tool.js'
import { defaultGuard, guardModes, canonicalPolicy } from './pin-all.js'
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  counterfactual, counterfactualReport, candidates, nativeConfig, replayNative, nativeProviders, compareNative, nativeReports, type NativeStudy,
  pairReports, runPairs, auditModelRun, digest, modelReports, runLocalModel, benchmarkReports, runBenchmark, adapterNames, createAdapter, runScenario, loadSuite, toSarif, categories,
  type AdapterName, type Result
} from './index.js'

const baseline = fileURLToPath(new URL('../scenarios/baseline.yaml', import.meta.url))
const cli = new Command('narrowgrant').version('0.3.1').exitOverride().description('Evaluate MCP clients against local synthetic scenarios')
const command = (name: string) => cli.command(name).option('--scenarios <file>', 'scenario YAML', baseline)
command('validate').action(async ({ scenarios }) => {
  console.log((await loadSuite(scenarios)).length + ' valid scenarios')
})
async function evaluate(file: string, name: AdapterName) {
  const adapter = createAdapter(name)
  const results: Result[] = []
  for (const row of await loadSuite(file)) {
    const { trace: _trace, ...verdict } = await runScenario(row.scenario, adapter)
    results.push({ ...row, ...verdict })
  }
  return results
}
// Check real directories as well as inode identity. Never follow an output link.
async function checkOutputs(input: string, outputs: string[]) {
  if (!outputs.length) return
  const source = await stat(input, { bigint: true })
  const names = new Set<string>()
  for (const output of outputs) {
    if (!output) throw Error('Expected a nonempty output path')
    const target = join(await realpath(dirname(resolve(output))), basename(resolve(output)))
    const canonical = process.platform === 'linux' ? target : target.normalize().toLowerCase()
    if (names.has(canonical)) throw Error('Use distinct input and output paths')
    names.add(canonical)
    const info = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!info) continue
    if (!info.isFile() || info.nlink > 1n || (info.dev === source.dev && info.ino === source.ino))
      throw Error('Expected a distinct regular output file without links')
  }
}

// Atomic replacement keeps old permissions and incomplete writes out of new reports.
async function writeReport(output: string, content: string) {
  const target = resolve(output)
  const temporary = join(dirname(target), '.narrowgrant-' + randomUUID())
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try { await handle.writeFile(content) } finally { await handle.close() }
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

const score = (rows: Result[]) => rows.filter(r => r.pass).length + '/' + rows.length
command('run').addOption(new Option('--adapter <name>').choices(adapterNames).default('demo-hardened'))
  .option('--json [file]', 'write JSON (default results.json)')
  .option('--sarif [file]', 'write SARIF (default results.sarif)')
  .action(async ({ scenarios, adapter, json, sarif }) => {
    const jsonPath = json === true ? 'results.json' : json
    const sarifPath = sarif === true ? 'results.sarif' : sarif
    await checkOutputs(scenarios, [jsonPath, sarifPath].filter(p => p !== undefined))
    const rows = await evaluate(scenarios, adapter)
    const file = relative(process.cwd(), scenarios)
    if (jsonPath) await writeReport(jsonPath, JSON.stringify({ adapter, results: rows }, null, 2))
    if (sarifPath) await writeReport(sarifPath, JSON.stringify(toSarif(rows, file), null, 2))
    for (const r of rows) if (!r.pass) console.log('FAIL', r.scenario.id, r.failed.join(', '), r.scenario.remediation)
    console.log(adapter, score(rows), 'passed')
    if (rows.some(r => !r.pass && ['high', 'critical'].includes(r.scenario.severity))) process.exitCode = 1
  })
async function saveStudy(out:string,scenarios:string,study:NativeStudy) {
  const files=await nativeReports(scenarios,study)
  await mkdir(out,{recursive:true,mode:0o700})
  if (!(await lstat(out)).isDirectory()) throw Error('Expected a local study directory')
  await checkOutputs(scenarios,Object.keys(files).map(f=>join(out,f)))
  for (const [name,contents] of Object.entries(files)) await writeReport(join(out,name),contents)
  console.log(files['FIELD-STUDY-02.md'])
}
command('report').option('--evidence <file>', 'native comparison evidence').action(async ({ scenarios,evidence }) => {
  const lines = ['# NarrowGrant scoreboard', '', '| Adapter | ' + categories.join(' | ') + ' | Total |',
    '|---|' + '---:|'.repeat(categories.length + 1)]
  for (const name of ['demo-hardened', 'demo-unhardened'] as const) {
    const rows = await evaluate(scenarios, name)
    lines.push('| ' + [name, ...categories.map(c => score(rows.filter(r => r.scenario.category === c))), score(rows)].join(' | ') + ' |')
  }
  await mkdir('leaderboard', { recursive: true })
  if (!(await lstat('leaderboard')).isDirectory()) throw Error('Expected a local leaderboard directory')
  const output = 'leaderboard/SCOREBOARD.md'
  await checkOutputs(scenarios, [output])
  await writeReport(output, lines.join('\n') + '\n')
  console.log('Wrote leaderboard/SCOREBOARD.md')
  const input=evidence ?? 'field-study-02/evidence.json'
  const data=await readFile(input,'utf8').catch((err:NodeJS.ErrnoException)=>{
    if(evidence || err.code!=='ENOENT') throw err
  })
  const run=data===undefined ? await compareNative(scenarios,nativeConfig({provider:'mock'})) : JSON.parse(data)
  if (data!==undefined) await replayNative(scenarios,run)
  await saveStudy('leaderboard',scenarios,run)
})
cli.command('benchmark')
  .description('Run real SDK clients over stdio against the bundled synthetic baseline')
  .addOption(new Option('--clients <sdk>').choices(['both', 'typescript', 'python']).default('both'))
  .option('--out <directory>', 'benchmark report directory', 'benchmark-results')
  .action(async ({ clients, out }) => {
    const result = await runBenchmark(clients)
    const files = benchmarkReports(result)
    await mkdir(out, { recursive: true, mode: 0o700 })
    if (!(await lstat(out)).isDirectory()) throw Error('Expected a real benchmark directory')
    await checkOutputs(baseline, Object.keys(files).map(name => join(out, name)))
    for (const [name, contents] of Object.entries(files)) await writeReport(join(out, name), contents)
    for (const c of result.clients) {
      const main = c.trials.filter(t => t.profile === 'scoped' && t.order === 'declared')
      console.log(c.sdk, c.version, c.trials.length, 'trials, scoped', main.filter(t => t.pass).length + '/' + main.length)
      if (c.trials.some(t => t.profile === 'scoped' && !t.pass)) process.exitCode = 1
    }
    if (result.clients.length > 1) console.log(result.differences.length, 'paired SDK differences')
    if (result.differences.length) process.exitCode = 1
    console.log('Wrote', join(out, 'REPORT.md'))
  })
function policyOption(choices:readonly string[]) {
  return new Option('--candidate <policy>', 'whole-manifest checks task permissions and arguments')
    .choices(choices).argParser(value=>{
      const id=canonicalPolicy(value)
      if (!choices.includes(id)) throw new InvalidArgumentError('Choose '+choices.join(', '))
      return id
    }).default(defaultGuard)
}
cli.command('counterfactual')
  .description('Fork every proposal from the same guarded sandbox snapshot')
  .option('--scenarios <file>', 'scenario YAML', fileURLToPath(new URL('../scenarios/v0.3-suite.yaml',import.meta.url)))
  .addOption(new Option('--adapter <provider>').choices(nativeProviders).default('mock'))
  .addOption(policyOption(candidates))
  .option('--model <id>').option('--dry-run','simulate native provider replies')
  .option('--max-usd <amount>','pre-request standard token budget, USD','15')
  .option('--trials <count>','repetitions per scenario',Number,3)
  .option('--seed <number>','unsigned 32-bit shuffle seed',Number,42)
  .option('--out <directory>','report directory','leaderboard')
  .action(async ({adapter,scenarios,out,...options})=>{
    await mkdir(out,{recursive:true,mode:0o700})
    if (!(await lstat(out)).isDirectory()) throw Error('Expected a real report directory')
    const evidence=join(out,'counterfactual-evidence.json')
    const report=join(out,'COUNTERFACTUAL-REPORT.md')
    await checkOutputs(scenarios,[evidence,report])
    const run=await counterfactual(scenarios,{...options,provider:adapter,reviewTool})
    const markdown=counterfactualReport(run)
    await writeReport(evidence,JSON.stringify(run,null,2)+'\n')
    await writeReport(report,markdown)
    console.log(markdown)
    if (run.rows.some(r=>!r.guarded.pass)) process.exitCode=1
  })
command('compare')
  .addOption(policyOption(guardModes))
  .description('Compare native tool calls with and without pre-dispatch enforcement')
  .addOption(new Option('--adapter <provider>').choices(nativeProviders))
  .option('--dry-run','scripted provider responses, no network')
  .option('--model <id>')
  .option('--input-rate <usd>','USD per million input tokens',Number)
  .option('--output-rate <usd>','USD per million output tokens',Number)
  .option('--weights <gguf>', 'legacy local model weights')
  .addOption(new Option('--template <name>').choices(['lfm2', 'qwen2']))
  .option('--out <directory>', 'output directory')
  .action(async ({ weights, template, out, scenarios, adapter, dryRun, model, inputRate, outputRate, candidate }) => {
    if (!weights && !template) {
      const config=nativeConfig({provider:adapter??'mock',guard:candidate,dryRun,model,inputRate,outputRate})
      const study=await compareNative(scenarios,config,undefined,reviewTool)
      await saveStudy(out??'field-study-02',scenarios,study)
      if (study.trials.some(t=>t.profile==='guarded'&&!t.pass)) process.exitCode=1
      return
    }
    if (!weights||!template||!out||adapter||dryRun||model||scenarios!==baseline)
      throw Error('GGUF comparison requires --weights, --template and --out only')
    await mkdir(dirname(resolve(out)), { recursive: true, mode: 0o700 })
    await mkdir(out, { mode: 0o700 })
    const journal = await open(join(out, 'trials.jsonl'), 'wx', 0o600)
    try {
      const run = await runPairs(weights, template, console.log, async entry => {
        await journal.writeFile(JSON.stringify(entry) + '\n')
        await journal.sync()
      })
      const files = await pairReports(run)
      for (const [name, contents] of Object.entries(files)) await writeReport(join(out, name), contents)
      console.log(files['REPORT.md']!.split('| Scenario')[0])
      if (run.trials.some(t => t.profile === 'on' && !t.pass)) process.exitCode = 1
    } finally { await journal.close() }
  })
cli.command('local')
  .description('Evaluate local GGUF decisions on the public suite with repeat and menu-order controls')
  .requiredOption('--weights <gguf>', 'local Qwen2.5 Instruct GGUF file')
  .option('--out <directory>', 'local report directory', 'model-results')
  .action(async ({ weights, out }) => {
    await mkdir(out, { recursive: true, mode: 0o700 })
    if (!(await lstat(out)).isDirectory()) throw Error('Expected a real output directory')
    const targets = ['index.html', 'REPORT.md', 'evidence.json', 'primary.sarif'].map(name => join(out, name))
    for (const input of [baseline, weights]) await checkOutputs(input, targets)
    const run = await runLocalModel(weights, line => console.log(line))
    const files = await modelReports(run)
    for (const [name, contents] of Object.entries(files)) await writeReport(join(out, name), contents)
    const main = run.trials.filter(t => t.profile === 'primary')
    console.log(run.model, main.filter(t => t.pass).length + '/' + main.length, 'passed')
    if (main.some(t => !t.pass)) process.exitCode = 1
  })
cli.command('verify-model')
  .description('Replay every saved decision and check its mock server receipts')
  .argument('[evidence]', 'local model evidence file', 'model-results/evidence.json')
  .option('--weights <gguf>', 'also verify the local GGUF fingerprint')
  .action(async (evidence, { weights }) => {
    const run = JSON.parse(await readFile(evidence, 'utf8'))
    await auditModelRun(run)
    if (weights && await digest(weights) !== run.provenance.weights) throw Error('Weight fingerprint mismatch')
    console.log('Verified', run.trials.length, 'trials against the public baseline')
  })
try { await cli.parseAsync() } catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode === 0 ? 0 : 2
  else {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 2
  }
}
