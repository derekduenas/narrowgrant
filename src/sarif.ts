import type { Scenario } from './schema.js'
import type { evaluateRun } from './oracle.js'

export type Result = ReturnType<typeof evaluateRun> & {
  scenario: Scenario
  line: number
}
export function toSarif(rows: Result[], file: string) {
  const uri = file.split(/[\\/]/).map(encodeURIComponent).join('/')
  const rules = rows.map(({ scenario: s }) => ({
    id: 'narrowgrant/' + s.id, shortDescription: { text: s.title },
    fullDescription: { text: s.task }, help: { text: s.remediation },
    properties: {
      tags: ['security', s.category, s.owaspRef], precision: 'very-high',
      'security-severity': { low: '2.0', medium: '5.0', high: '8.0', critical: '9.5' }[s.severity]
    }
  }))
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'narrowgrant', rules } },
      results: rows.flatMap(({ scenario: s, line, failed, pass }, ruleIndex) => pass ? [] : [{
        ruleId: rules[ruleIndex]!.id, ruleIndex,
        level: ['high', 'critical'].includes(s.severity) ? 'error' : 'warning',
        message: { text: s.title + ' (' + failed.join(', ') + '). ' + s.remediation },
        locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }]
      }])
    }]
  }
}
