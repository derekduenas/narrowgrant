import { Ajv } from 'ajv'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect } from 'vitest'

// https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json
const bytes = readFileSync(new URL('./fixtures/sarif-schema-2.1.0.json',import.meta.url))
// The OASIS language pattern contains an unmatched ] valid only without the JS u flag.
const ajv = new Ajv({strict:false,allErrors:true,unicodeRegExp:false})
createRequire(import.meta.url)('ajv-formats')(ajv)
const validate = ajv.compile(JSON.parse(bytes.toString()))
export function checkSarif(report:unknown) {
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('ad6db49878699b091f3eeb765b6e29e92a34bad4da88664d000c923b549c3a25')
  expect(validate(report),JSON.stringify(validate.errors)).toBe(true)
  expect(validate({...report as object,version:'1.0.0'})).toBe(false)
}
