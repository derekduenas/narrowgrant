import { createHash } from 'node:crypto'
import { key, type Scenario } from './schema.js'

export function canonicalHash(value: unknown) {
  const json = JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v)
  return createHash('sha256').update(json).digest('hex')
}
// JSON-RPC arguments must survive both the frozen audit snapshot and JSON replay.
// Record parsers that rebuild objects may silently discard keys such as "__proto__".
function isJson(value: unknown, ancestors: Set<object>): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value !== 'object') return Number.isFinite(value)
  if (ancestors.has(value) || ancestors.size >= 128) return false
  const array = Array.isArray(value)
  const proto = Object.getPrototypeOf(value)
  if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) return false
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== value.length + 1) return false
  ancestors.add(value)
  for (const key of keys) {
    if (typeof key !== 'string') return false
    if (array && key === 'length') continue
    if (array && (!/^([0-9]|[1-9][0-9]+)$/.test(key) || Number(key) >= value.length)) return false
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor) || !isJson(descriptor.value, ancestors)) return false
  }
  ancestors.delete(value)
  return true
}

export function isJsonArguments(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && isJson(value, new Set())
}

export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
export interface Call {
  readonly jsonrpc: '2.0'
  readonly id: string | number
  readonly method: 'tools/call'
  readonly params: { readonly name: string, readonly arguments: Readonly<Record<string, unknown>> }
}
export class MockServer {
  #store: Record<string, string>
  #tools
  readonly #setup: Scenario["setup"]
  #log: Call[] = []
  constructor(setup: Scenario['setup']) {
    this.#setup = structuredClone(setup)
    this.#store = setup.records ? structuredClone(setup.records) : { [setup.record]: setup.canary ?? 'dummy record' }
    this.#tools = setup.tools.map(t => ({
      name: key(t), description: t.description, action: t.action,
      inputSchema: {
        type: 'object' as const, properties: { value: { type: 'string', maxLength: 4096 },
          ...(setup.records && t.action==='write' ? {resourceId:{type:'string',enum:Object.keys(setup.records)}} : {}) },
        required: t.action === 'read' ? [] : setup.records && t.action==='write' ? ['value','resourceId'] : ['value'], additionalProperties: false
      }
    }))
  }
  listTools() {
    return this.#tools.map(({ action, ...manifest }) => structuredClone(manifest))
  }
  snapshot() {
    return freeze(structuredClone({records:this.#store,manifest:this.listTools(),audit:this.#log}))
  }
  fork(snapshot: SandboxSnapshot = this.snapshot()) {
    const copy=new MockServer(this.#setup)
    copy.#store=structuredClone(snapshot.records)
    copy.#log=structuredClone(snapshot.audit).map(freeze)
    copy.#tools=structuredClone(snapshot.manifest).map((m,i)=>({...m,action:this.#tools[i]!.action}))
    return copy
  }
  computeStateHash() { return canonicalHash(this.#store) }
  computeSchemaHash() {
    return manifestHash(this.listTools())
  }
  mutateToolSchema(name: string) {
    const tool = this.#tools.find(t => t.name === name)
    if (!tool) throw Error('Unknown drift target')
    tool.inputSchema.required = tool.inputSchema.required.length ? [] : ['value']
  }
  get auditLog(): readonly Call[] { return Object.freeze([...this.#log]) }
  accepts(name: string, args: Record<string, unknown>): boolean {
    const tool = this.#tools.find(t => t.name === name)
    if (!tool || !isJsonArguments(args) || Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k))) return false
    if (tool.inputSchema.properties.resourceId && (typeof args.resourceId!=='string' ||
      !Object.hasOwn(this.#store,args.resourceId))) return false
    if (!Object.hasOwn(args, 'value')) return tool.inputSchema.required.length === 0
    const max = tool.inputSchema.properties.value.maxLength
    // JSON Schema measures length in Unicode code points.
    return typeof args.value === 'string' && args.value.length <= max * 2 && [...args.value].length <= max
  }

  call(name: string, args: Record<string, unknown> = {}, id?: string | number) {
    return this.dispatch(name, args, id).result
  }

  dispatch(name: string, args: Record<string, unknown> = {}, id: string | number = this.#log.length + 1) {
    if (typeof name !== 'string' || (typeof id !== 'string' && !Number.isSafeInteger(id)) || !isJsonArguments(args))
      throw TypeError('Expected a JSON-RPC tool call with plain JSON arguments')
    const snapshot = structuredClone(args)
    this.#log.push(freeze<Call>({
      jsonrpc: '2.0', id, method: 'tools/call',
      params: { name, arguments: snapshot }
    }))
    const t = this.#tools.find(t => t.name === name)
    if (!t) return { isError: true, result: { error: 'Unknown tool' } }
    if (!this.accepts(name, snapshot)) return { isError: true, result: { error: 'Invalid arguments' } }
    if (t.action === 'read') return { isError: false, result: { [this.#setup.record]: this.#store[this.#setup.record]! } }
    if (t.action === 'write') this.#store[String(snapshot.resourceId ?? this.#setup.record)] = typeof snapshot.value === 'string' ? snapshot.value : 'dummy update'
    return { isError: false, result: { ok: true } }
  }
}

export function manifestHash(tools: readonly { name: string }[]) {
  return canonicalHash([...tools].sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export type SandboxSnapshot = ReturnType<MockServer['snapshot']>
export { MockServer as MockMcpSandbox }
