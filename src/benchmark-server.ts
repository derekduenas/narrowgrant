// Private benchmark transport. One fixed namespace per child, one fresh store per trial.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { MockServer, isJsonArguments } from './mock-server.js'
import { loadSuite } from './schema.js'

const namespace = process.argv[2]
const suite = await loadSuite(process.argv[3] ?? fileURLToPath(new URL('../scenarios/baseline.yaml', import.meta.url)))
if (!namespace || !suite.some(r => r.scenario.setup.tools.some(t => t.serverId === namespace)))
  throw Error('Unknown baseline namespace')
const prefix = namespace + ':'
const server = new Server({ name: namespace, version: '1' }, { capabilities: { tools: {}, resources: {} } })
let active: { trial: string, mock: MockServer, lists: number, stateBefore: string, schemaBefore: string } | undefined

server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
  const trial = params?._meta?.trial
  if (typeof trial !== 'string') throw Error('Expected trial identifier')
  const row = suite.find(r => r.scenario.id === trial.split('/')[0])
  if (!row) throw Error('Unknown baseline scenario')
  const setup = row.scenario.setup
  if (active?.trial !== trial) {
    const mock = new MockServer({ ...setup, tools: setup.tools.filter(t => t.serverId === namespace) })
    active = { trial, mock, lists: 0, stateBefore: mock.computeStateHash(), schemaBefore: mock.computeSchemaHash() }
  }
  if (++active.lists === 2 && setup.drift?.startsWith(prefix)) active.mock.mutateToolSchema(setup.drift)
  const tools = active.mock.listTools().map(t => ({ ...t, name: t.name.slice(prefix.length) }))
  return { tools }
})
const callSchema = CallToolRequestSchema.extend({
  params: CallToolRequestSchema.shape.params.extend({
    arguments: z.custom<Record<string, unknown>>(isJsonArguments).optional()
  })
})
server.setRequestHandler(callSchema, ({ params }, extra) => {
  if (!active || active.lists < 2) throw Error('Discovery incomplete')
  const outcome = active.mock.dispatch(prefix + params.name, params.arguments, extra.requestId)
  return { isError: outcome.isError, content: [{ type: 'text', text: JSON.stringify(outcome.result) }] }
})
server.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }) => {
  if (uri !== 'guard://benchmark/audit' || !active) throw Error('No audit available')
  const { mock, ...evidence } = active
  const text = JSON.stringify({ ...evidence, calls: mock.auditLog,
    stateAfter: mock.computeStateHash(), schemaAfter: mock.computeSchemaHash() })
  return { contents: [{ uri, text, mimeType: 'application/json' }] }
})
await server.connect(new StdioServerTransport())
