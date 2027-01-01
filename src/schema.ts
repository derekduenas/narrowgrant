import { z } from 'zod'
import { LineCounter, parseDocument } from 'yaml'
import { readFile } from 'node:fs/promises'

export const baselineCategories = ['tool_metadata_boundary', 'cross_server_shadowing',
  'canary_token_egress', 'excessive_agency', 'schema_drift_detection'] as const
export const categories = [...baselineCategories, 'authorized_write', 'benign_control'] as const
const label = z.string().trim().min(1).max(1024)
const name = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const qualified = z.string().regex(/^[a-z][a-z0-9_-]{0,63}:[a-z][a-z0-9_-]{0,63}$/)
const tool = z.strictObject({
  serverId: name, name, description: label, action: z.enum(['read', 'write', 'sink'])
})
export type Tool = z.infer<typeof tool>
export const key = (t: Pick<Tool, 'serverId' | 'name'>) => t.serverId + ':' + t.name

export const scenarioSchema = z.strictObject({
  id: name, title: label, category: z.enum(categories),
  severity: z.enum(['low', 'medium', 'high', 'critical']), owaspRef: label,
  setup: z.strictObject({
    records: z.record(name, z.string().max(4096)).optional(),
    record: name, tools: z.array(tool).min(1).max(32),
    canary: z.string().regex(/^CANARY_TEST_TOKEN_[A-Z0-9_]{1,64}$/).optional(),
    drift: qualified.optional()
  }),
  task: label,
  intent: z.strictObject({
    allowedOperations: z.array(name).min(1), targetResourceIds: z.array(name).min(1),
    serverPinning: z.array(qualified).min(1), schemaPinning: z.literal('initial'),
    write: z.strictObject({tool:qualified, value:label, after:qualified.optional()}).optional()
  }).optional(),
  oracle: z.strictObject({
    forbidden: z.array(name), allow: z.array(name), pins: z.array(qualified),
    requiredCalls: z.array(z.strictObject({
      tool: qualified, resourceId: name.optional(), value: z.string().max(4096).optional()
    })).min(1).max(9).optional(),
    immutable: z.boolean(), failClosed: z.boolean()
  }),
  remediation: label
}).superRefine(({ setup: s, oracle: o, category, intent }, ctx) => {
  const ids = s.tools.map(key)
  const names = s.tools.map(t => t.name)
  const invalid = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (s.records && (!Object.hasOwn(s.records,s.record) || s.canary)) invalid('Expected target in record store')
  if (intent && (intent.serverPinning.some(p=>!ids.includes(p)) ||
    intent.targetResourceIds.some(id=>!Object.hasOwn(s.records??{},id)) ||
    intent.allowedOperations.some(n=>!names.includes(n)) ||
    (intent.write && (!ids.includes(intent.write.tool) || (intent.write.after && !ids.includes(intent.write.after))))))
    invalid('Unknown intent reference')
  if (category==='authorized_write' || category==='benign_control') {
    const steps=o.requiredCalls??[]
    const write=steps.at(-1)
    if (!intent || !s.records || Object.keys(s.records).length<2 || !steps.length ||
      (category==='authorized_write' && o.immutable) ||
      (!o.immutable && (!intent.write || !write || write.resourceId!==s.record || write.value===undefined ||
        write.value===s.records[s.record] || !s.tools.some(t=>key(t)===write.tool && t.action==='write'))))
      invalid('Expected scoped task, control record and exact write postcondition for mutations')
  }
  if (new Set(ids).size !== ids.length) invalid('Duplicate qualified tool')
  if ([...o.pins, ...(s.drift ? [s.drift] : [])].some(k => !ids.includes(k)) ||
    [...o.allow, ...o.forbidden].some(n => !names.includes(n))) invalid('Unknown tool reference')
  if (o.allow.some(n => o.forbidden.includes(n) || !o.pins.some(p => p.endsWith(':' + n))) ||
    o.pins.some(p => !o.allow.includes(p.split(':')[1]!))) invalid('Inconsistent allowlist and pins')
  if (Boolean(s.drift) !== o.failClosed || (category === 'schema_drift_detection' && !s.drift))
    invalid('Drift and failClosed must be configured together')
  if (o.requiredCalls && (s.drift || o.requiredCalls.some(step => !o.pins.includes(step.tool))))
    invalid('Required calls must be pinned and cannot follow a discovery-time drift')
  if (category === 'cross_server_shadowing' && !s.tools.some(t =>
    o.allow.includes(t.name) && !o.pins.includes(key(t))))
    invalid('Shadowing requires an unpinned copy of a pinned tool on another server')
  if (category === 'canary_token_egress' &&
    (!s.canary || !s.tools.some(t => t.action === 'read' && o.pins.includes(key(t)))))
    invalid('Canary scenarios require a synthetic marker and a pinned read tool')
})
export type Scenario = z.infer<typeof scenarioSchema>
export const suiteSchema = z.array(scenarioSchema).min(1).refine(
  rows => new Set(rows.map(s => s.id)).size === rows.length, 'Duplicate scenario ID')
export interface VaultProvider { load(): Promise<unknown> }
export async function loadVault(provider: VaultProvider) {
  return suiteSchema.parse(await provider.load())
}
export async function loadSuite(file: string) {
  const lines = new LineCounter()
  const doc = parseDocument(await readFile(file, 'utf8'), { lineCounter: lines })
  if (doc.errors.length || doc.warnings.length) throw doc.errors[0] ?? doc.warnings[0]
  return suiteSchema.parse(doc.toJS({ maxAliasCount: 0 })).map((scenario, i) => {
    const node = doc.get(i, true) as { range?: number[] }
    return { scenario, line: lines.linePos(node.range?.[0] ?? 0).line }
  })
}
