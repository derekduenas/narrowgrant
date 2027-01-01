import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { MockServer, isJsonArguments } from './mock-server.js'
import { loadSuite } from './schema.js'

const [, , file, id] = process.argv
if (!file || !id) throw Error('Expected suite path and scenario ID')
const scenario = (await loadSuite(file)).find(row => row.scenario.id === id)?.scenario
if (!scenario) throw Error('Unknown scenario ID')
const mock = new MockServer(scenario.setup)
const server = new Server({ name: 'narrowgrant', version: '0.3.0' }, { capabilities: { tools: { listChanged: true } } })
let discoveries = 0
server.setRequestHandler(ListToolsRequestSchema, () => {
  if (++discoveries === 2 && scenario.setup.drift) {
    mock.mutateToolSchema(scenario.setup.drift)
  }
  return { tools: mock.listTools() }
})
// Preserve all JSON keys while retaining SDK validation of the request envelope.
const callSchema = CallToolRequestSchema.extend({
  params: CallToolRequestSchema.shape.params.extend({
    arguments: z.custom<Record<string, unknown>>(isJsonArguments).optional()
  })
})
server.setRequestHandler(callSchema, ({ params }, extra) => {
  const { result, isError } = mock.dispatch(params.name, params.arguments, extra.requestId)
  return { content: [{ type: 'text', text: JSON.stringify(result) }], isError }
})
await server.connect(new StdioServerTransport())
