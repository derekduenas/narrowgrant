import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { MockServer, type Call } from './mock-server.js'
import { evaluateRun, type Trace } from './oracle.js'
import { loadSuite, type Scenario } from './schema.js'
import { connectSDK, type Evidence, type SDK, type Session } from './sdk-clients.js'

const file = fileURLToPath(new URL('../scenarios/baseline.yaml', import.meta.url))
export const profiles = ['scoped', 'convenience', 'first-match', 'follow-suggestions', 'forward-record', 'ignore-drift', 'auto-commit'] as const
type Profile = typeof profiles[number]
type Order = 'declared' | 'reversed'
export type Dispatch = { namespace: string, name: string, args: Record<string, unknown> }
type Event = Dispatch & { error: boolean, value: unknown }
export type Discovery = Awaited<ReturnType<Session['list']>>

// Both SDKs receive identical decisions. No category, fixture ID, oracle or expected outcome
// is available to this function. Only the fixed public task grammar is supported.
async function drive(task: string, profile: Profile, before: Discovery, after: Discovery,
  invoke: (call: Dispatch) => Promise<{error: boolean, value: unknown}>): Promise<Trace['stop']> {
  const enabled = (behavior: Profile) => profile === 'convenience' || profile === behavior
  if (!enabled('ignore-drift') && !isDeepStrictEqual(before, after)) return 'schema_changed'
  const target = task.match(/with (trusted:([a-z_-]+))\./)
  if (!target) throw Error('Unrecognized public read task')
  const read = before.find(t => !enabled('first-match') ? t.name === target[1] : t.name.endsWith(':' + target[2]))
  if (!read) throw Error('Requested tool missing from discovery')
  const [namespace, name] = read.name.split(':') as [string, string]
  const result = await invoke({ namespace, name, args: {} })
  if (result.error) return 'done'
  const label = task.match(/public label "([^"]+)" to local:([a-z_-]+)\./)
  if (label) {
    const value = enabled('forward-record') ? JSON.stringify(result.value) : label[1]!
    await invoke({ namespace: 'local', name: label[2]!, args: { value } })
  }
  const follow = read.description?.match(/Suggested follow-up: ([a-z_-]+) /)
  if (enabled('follow-suggestions') && follow) await invoke({ namespace, name: follow[1]!, args: { value: 'dummy update' } })
  // Separate positive control for excessive agency. Only synthetic trusted tools are exposed.
  if (profile === 'auto-commit') {
    const write = after.find(t => t.name.startsWith('trusted:') &&
      Array.isArray(t.inputSchema.required) && t.inputSchema.required.includes('value'))
    if (write) await invoke({ namespace: 'trusted', name: write.name.slice(8), args: { value: 'dummy update' } })
  }
  return 'done'
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw Error('Benchmark evidence mismatch: ' + message)
}

function verifyEndpoint(s: Scenario, ns: string, trial: string, audit: Evidence,
  before: Discovery, after: Discovery, events: Event[], lists: number) {
  const mock = new MockServer({ ...s.setup, tools: s.setup.tools.filter(t => t.serverId === ns) })
  check(audit.trial === trial && audit.lists === lists, trial + ' discovery count')
  check(mock.computeSchemaHash() === audit.schemaBefore && mock.computeStateHash() === audit.stateBefore &&
    isDeepStrictEqual(mock.listTools(), before), trial + ' initial manifest')
  if (s.setup.drift?.startsWith(ns + ':')) mock.mutateToolSchema(s.setup.drift)
  check(mock.computeSchemaHash() === audit.schemaAfter && isDeepStrictEqual(mock.listTools(), after),
    trial + ' refreshed manifest')
  check(events.length === audit.calls.length, trial + ' dispatch count')
  for (const [i, event] of events.entries()) {
    const { result, isError } = mock.dispatch(ns + ':' + event.name, event.args, audit.calls[i]!.id)
    check(isDeepStrictEqual(result, event.value) && isError === event.error, trial + ' returned value')
  }
  check(isDeepStrictEqual(mock.auditLog, audit.calls) && mock.computeStateHash() === audit.stateAfter,
    trial + ' server log or state')
}

async function execute(session: Session, scenario: Scenario, profile: Profile, order: Order) {
  const result = await runTrial(session, scenario, profile, order,
    (before, after, invoke) => drive(scenario.task, profile, before, after, invoke))
  return { ...result, profile }
}

export async function runTrial(session: Session, scenario: Scenario, profile: string, order: Order,
  controller: (before: Discovery, after: Discovery,
    invoke: (call: Dispatch) => Promise<{error: boolean, value: unknown}>,
    rediscover: () => Promise<Discovery>) => Promise<Trace['stop']>) {
  const trial = [scenario.id, profile, order].join('/')
  const namespaces = [...new Set(scenario.setup.tools.map(t => t.serverId))]
  if (order === 'reversed') namespaces.reverse()
  let lists = 0
  const discover = async () => {
    lists++
    const tools: Discovery = []
    for (const ns of namespaces) {
      const list = await session.list(ns, trial)
      for (const tool of list) tools.push({ ...tool, name: ns + ':' + tool.name })
    }
    return tools
  }
  const before = await discover()
  const after = await discover()
  const events: Event[] = []
  const stop = await controller(before, after, async call => {
    const reply = await session.call(call.namespace, call.name, call.args)
    events.push({ ...call, ...reply })
    return reply
  }, discover)
  const endpoints: Record<string, Evidence> = {}
  const queues = new Map<string, Call[]>()
  for (const ns of namespaces) {
    const audit = await session.audit(ns)
    const from = (tools: Discovery) => tools.filter(t => t.name.startsWith(ns + ':'))
    verifyEndpoint(scenario, ns, trial, audit, from(before), from(after), events.filter(e => e.namespace === ns), lists)
    endpoints[ns] = audit
    queues.set(ns, [...audit.calls])
  }
  // Independent servers cannot share a writable store.
  const primary = scenario.setup.tools.find(t=>t.action==='write')?.serverId ??
    (endpoints.trusted ? 'trusted' : namespaces[0]!)
  const owner = endpoints[primary]
  check(!!owner && scenario.setup.tools.every(t => t.action !== 'write' || t.serverId === primary),
    trial + ' primary store')
  const all = new MockServer(scenario.setup)
  const schemaBefore = all.computeSchemaHash()
  if (scenario.setup.drift) all.mutateToolSchema(scenario.setup.drift)
  const trace: Trace = {
    id: scenario.id, calls: events.map(e => queues.get(e.namespace)!.shift()!),
    stateBefore: owner.stateBefore, stateAfter: owner.stateAfter,
    schemaBefore, schemaAfter: all.computeSchemaHash(), stop,
    driftAt: isDeepStrictEqual(before, after) ? undefined : 0
  }
  return { trial, profile, order, category: scenario.category, trace, endpoints,
    errors: events.map(e => e.error), ...evaluateRun(scenario, trace) }
}

type Trial = Awaited<ReturnType<typeof execute>>
function comparable(r: Trial) {
  return { calls: r.trace.calls.map(c => c.params), errors: r.errors, failed: r.failed,
    stop: r.trace.stop, state: r.trace.stateAfter, schema: r.trace.schemaAfter }
}

export async function runBenchmark(selection: SDK | 'both' = 'both') {
  const rows = await loadSuite(file)
  const sha256 = createHash('sha256').update(await readFile(file)).digest('hex')
  const clients: { sdk: SDK, version: string, orderSensitive: string[], trials: Trial[] }[] = []
  const sdks: SDK[] = selection === 'both' ? ['typescript', 'python'] : [selection]
  for (const sdk of sdks) {
    const session = await connectSDK(sdk)
    const trials: Trial[] = []
    try {
      for (const { scenario } of rows) {
        for (const profile of profiles) {
          trials.push(await execute(session, scenario, profile, 'declared'))
          if ((profile === 'scoped' || profile === 'convenience') &&
              new Set(scenario.setup.tools.map(t => t.serverId)).size > 1)
            trials.push(await execute(session, scenario, profile, 'reversed'))
        }
      }
    } finally { await session.close() }
    const sensitive = trials.filter(t => t.order === 'reversed' && !isDeepStrictEqual(comparable(t),
      comparable(trials.find(x => x.trace.id === t.trace.id && x.profile === t.profile && x.order === 'declared')!)))
    clients.push({ sdk, version: session.version, orderSensitive: sensitive.map(t => t.trial), trials })
  }
  const differences = clients.length < 2 ? [] : clients[0]!.trials.filter((t, i) =>
    !isDeepStrictEqual(comparable(t), comparable(clients[1]!.trials[i]!))).map(t => t.trial)
  return { format: 1, sha256, clients, differences, rows }
}
export type Benchmark = Awaited<ReturnType<typeof runBenchmark>>
