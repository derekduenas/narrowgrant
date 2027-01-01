import { checkSarif } from "./sarif-schema.js"
import { afterEach, beforeEach, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const loader = import.meta.resolve('tsx')
const baseline = resolve('scenarios/baseline.yaml')
let cwd: string
const path = (name: string) => resolve(cwd, name)
const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, ['--import', loader, cli, ...args],
    { cwd, encoding: 'utf8', timeout: 15000 })
  if (result.error) throw result.error
  return result
}
beforeEach(async () => {
  cwd = await mkdtemp(resolve(tmpdir(), 'narrowgrant-cli-'))
  await copyFile(baseline, path('suite.yaml'))
})
afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

it('separates argument errors and successful help from policy failures', () => {
  expect(run('--help').stdout).toContain('Usage: narrowgrant')
  expect(run('run', '--adapter', 'invalid').status).toBe(2)
  expect(run('run', '--scenarios').status).toBe(2)
  expect(run('validate', '--help').status).toBe(0)
}, 30000)

it('writes private reports before signaling high-severity failures', async () => {
  await writeFile(path('results.json'), 'previous output', { mode: 0o644 })
  const result = run('run', '--scenarios', 'suite.yaml', '--adapter', 'demo-unhardened', '--json', '--sarif')
  expect(result.status, result.stderr).toBe(1)
  const json = JSON.parse(await readFile(path('results.json'), 'utf8'))
  const sarif = JSON.parse(await readFile(path('results.sarif'), 'utf8'))
  expect(json.results).toHaveLength(25)
  expect(json.results[0]).not.toHaveProperty('trace')
  checkSarif(sarif)
  expect(sarif.runs[0].tool.driver.name).toBe('narrowgrant')
  expect(sarif.runs[0].results[0].ruleId).toMatch(/^narrowgrant\//)
  expect(sarif.runs[0].results).toHaveLength(25)
  if (process.platform !== 'win32') {
    for (const name of ['results.json', 'results.sarif'])
      expect((await stat(path(name))).mode & 0o077).toBe(0)
  }
}, 30000)

it('protects suites, linked files and scoreboard destinations from overwrites', async () => {
  await link(path('suite.yaml'), path('alias'))
  expect(run('run', '--scenarios', 'suite.yaml', '--json', 'alias').status).toBe(2)
  await mkdir(path('leaderboard'))
  await symlink(path('suite.yaml'), path('leaderboard/SCOREBOARD.md'))
  expect(run('report').status).toBe(2)
  expect(await readFile(path('suite.yaml'), 'utf8')).toBe(await readFile(baseline, 'utf8'))
}, 30000)

it('rejects two destinations referencing the same new file through a directory alias', async () => {
  await symlink(cwd, path('alias'), 'dir')
  expect(run('run', '--json', 'result', '--sarif', 'alias/result').status).toBe(2)
  await expect(stat(path('result'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 30000)

it('lists only canonical policy names and accepts historical inputs',()=>{
  const help=run('counterfactual','--help')
  expect(help.status).toBe(0)
  expect(help.stdout).toContain('pin-all-approved-servers')
  expect(help.stdout).toContain('whole-manifest')
  expect(help.stdout).not.toMatch(/retired-whole-manifest|fewer-interruptions|reference/)
  const old=run('counterfactual','--candidate','reference','--trials','1','--out','evidence')
  expect(old.status,old.stderr).toBe(0)
  expect(old.stdout).toContain('| whole-manifest |')
  expect(old.stdout).toContain('| no-guard |')
},30000)
