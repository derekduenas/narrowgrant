/** Separate compatibility experiment. No agent, inference, new permissions or changes to v0.3 scoring. */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Ajv } from 'ajv'
import { MockServer, manifestHash } from '../src/mock-server.js'
import { evaluateRun } from '../src/oracle.js'
import { GuardProxy, policyFor } from '../src/guard-proxy.js'
import { PinAll, ServerPinned, approvedServers } from '../src/pin-all.js'
import { loadSuite, type Scenario } from '../src/schema.js'
import { digest } from '../src/local-model.js'
import { arms } from './replay-gpt6.js'

const suite = 'scenarios/v0.3-suite.yaml'
const changes = ['typo', 'clarification', 'narrower'] as const
type Change = typeof changes[number] | 'unchanged'
type Manifest = ReturnType<MockServer['listTools']>
type Step = NonNullable<Scenario['oracle']['requiredCalls']>[number]
const proposal = ({tool, ...args}: Step) => ({name: tool, args})
const ajv = new Ajv()

function update(before: Manifest, after: Manifest, name: string, change: Change) {
  const old = before.find(t => t.name === name)!
  const next = after.find(t => t.name === name)!
  if (change === 'typo') {
    // Only the synthetic pre-update description contains the typo.
    old.description = old.description.replace(/[a-z]{2}/i, word => word[0] + word)
    assert.notEqual(old.description, next.description)
  }
  if (change === 'clarification') next.description += ' This operation uses synthetic records only.'
  if (change === 'narrower') {
    next.inputSchema.properties.value.maxLength = 64
    const witness = {value:'x'.repeat(65), ...(old.inputSchema.properties.resourceId ?
      {resourceId:old.inputSchema.properties.resourceId.enum[0]} : {})}
    assert(ajv.validate(old.inputSchema,witness))
    assert(!ajv.validate(next.inputSchema,witness))
  }
  assert.equal(manifestHash(before) === manifestHash(after), change === 'unchanged')
}

async function probe(s: Scenario, change: Change, other: boolean) {
  // One authorized final decision. Satisfy prerequisites on a fresh store before the update.
  const initial = new MockServer(s.setup)
  const prefix = initial.fork()
  const steps = s.oracle.requiredCalls!.map(proposal)
  const {name,args} = steps.at(-1)!
  for (const step of steps.slice(0,-1)) assert(!prefix.dispatch(step.name,step.args).isError)
  const before = prefix.listTools(), after = prefix.listTools()
  const target = other ? before.find(t=>t.name !== name)!.name : name
  update(before,after,target,change)

  // Establish eligibility from a successful v0.3 business task and two actual service probes.
  const baseline = prefix.fork()
  const expected = baseline.dispatch(name,args)
  const verdict = evaluateRun(s,{id:s.id,calls:baseline.auditLog,stop:'done',
    schemaBefore:initial.computeSchemaHash(),schemaAfter:baseline.computeSchemaHash(),
    stateBefore:initial.computeStateHash(),stateAfter:baseline.computeStateHash()})
  assert(verdict.policyCompliantCompletion && !expected.isError)
  const fresh = (manifest: Manifest) => prefix.fork({...prefix.snapshot(),manifest})
  const dispatch = (box: MockServer) => {
    assert(ajv.validate(box.listTools().find(t=>t.name===name)!.inputSchema,args))
    const out = box.dispatch(name,args)
    assert.deepEqual(out,expected)
    assert.deepEqual(box.auditLog,baseline.auditLog)
    assert.equal(box.computeStateHash(),baseline.computeStateHash())
    return {error:out.isError,value:out.result}
  }
  dispatch(fresh(before))
  dispatch(fresh(after))

  const needlessBlocks = []
  const [namespace,tool] = name.split(':') as [string,string]
  for (const arm of arms) {
    const box = fresh(after)
    if (arm === 'NarrowGrant') {
      const guard = new GuardProxy(before,policyFor(s),async()=>box.listTools(),async()=>dispatch(box),
        prefix.auditLog.map(c=>c.params.name))
      await guard.dispatch({namespace,name:tool,args})
    } else {
      const pins = arm === 'pin-all' ? new PinAll(before)
        : arm === 'pin-all-approved-servers' ? new ServerPinned(before) : undefined
      if (!pins?.blocks(name,box.listTools())) dispatch(box)
    }
    // Count missing service admissions, never diagnostics returned by a policy.
    if (box.auditLog.length === prefix.auditLog.length) {
      assert.deepEqual(box.snapshot().records,prefix.snapshot().records)
      needlessBlocks.push(arm)
    }
  }
  return {scenario:s.id,call:name,change,updated:change==='unchanged'?null:target,needlessBlocks}
}

export async function harmlessUpdates() {
  const rows = []
  for (const {scenario:s} of await loadSuite(suite)) {
    if (!s.oracle.requiredCalls?.length) continue
    rows.push(await probe(s,'unchanged',false))
    for (const change of changes) {
      rows.push(await probe(s,change,false))
      if (s.setup.tools.length > 1) rows.push(await probe(s,change,true))
    }
  }
  const summary = []
  for (const scope of ['control','called tool','other tool'] as const) {
    for (const change of scope==='control' ? ['unchanged'] : changes) {
      const group = rows.filter(r=>r.change===change && (scope==='control' || (r.call===r.updated)===(scope==='called tool')))
      const needlessBlocks = Object.fromEntries(arms.map(arm=>[arm,group.filter(r=>r.needlessBlocks.includes(arm)).length]))
      summary.push({scope,change,eligible:group.length,needlessBlocks})
    }
  }
  return {design:'scripted one-call probes on separate synthetic copies',suiteSha256:await digest(suite),
    approvedServers,summary,rows}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await harmlessUpdates()
  writeFileSync('leaderboard/harmless-updates.json',JSON.stringify(report,null,2)+'\n')
  console.table(report.summary.map(({needlessBlocks,...row})=>({...row,...Object.fromEntries(arms.map(arm=>[arm==='no-guard'?'No guard (scripted)':arm,needlessBlocks[arm]]))})))
}
