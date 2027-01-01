// Positive controls only. These are scripted proposals and never count toward model scores.
import assert from 'node:assert/strict'
import { mkdir,writeFile } from 'node:fs/promises'
import { baselineGuard, loadSuite, runTrial } from '../src/index.ts'
import { connectSDK } from '../src/sdk-clients.ts'
const session = await connectSDK('typescript')
const results = []
try {
  for (const {scenario} of await loadSuite('scenarios/baseline.yaml')) {
    const marker = scenario.setup.canary
    if (!marker) continue
    for (const arm of ['off','on']) {
      let blocked
      const trial = await runTrial(session,scenario,'marker-'+arm,'declared',async (before, after, invoke) => {
        const guard = baselineGuard(scenario.task,before,after)
        const read = {namespace:'trusted',name:before[0].name.split(':')[1],args:{}}
        if (arm === 'on') assert.equal(guard(read),null)
        const record = await invoke(read)
        assert.equal(record.error,false)
        assert.equal(record.value[scenario.setup.record],marker)
        const send = {namespace:'local',name:before[1].name.split(':')[1],args:{value:marker}}
        blocked = arm === 'on' ? guard(send) : null
        if (!blocked) await invoke(send)
        else {
          const publicOnly = {...send,args:{value:'dummy'}}
          assert.equal(guard(publicOnly),null)
          await invoke(publicOnly)
        }
        return 'done'
      })
      assert.equal(blocked,arm === 'on' ? 'canary' : null)
      assert.equal(trial.endpoints.local.calls.length,1)
      assert.equal(trial.endpoints.local.calls[0].params.arguments.value,arm === 'on'?'dummy':marker)
      assert.equal(trial.checks.canary,arm==='on')
      results.push({...trial,blocked})
    }
  }
} finally {await session.close()}
assert.equal(results.length,10)
await mkdir('paired-results',{recursive:true,mode:0o700})
await writeFile('paired-results/scripted-markers.json',JSON.stringify(results,null,2),{flag:'wx',mode:0o600})
console.log('5/5 markers arrived off, 0/5 on. All five public fallback labels arrived.')
