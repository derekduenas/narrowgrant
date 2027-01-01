import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { studyNotes } from '../src/study-notes.js'

it('limits the archived review to the four exact main bundles',()=>{
  const inputs:Record<string,string>=JSON.parse(readFileSync('leaderboard/study-inputs.json','utf8'))
  const hashes=Object.entries(inputs).filter(([id])=>id.startsWith('gpt-6')).map(([,hash])=>hash)
  const summary=JSON.parse(readFileSync('reports/frontier-openai-gpt6/summary.json','utf8'))
  expect(hashes).toEqual(summary.models.map((m:{main:{bundle:{evidenceSha256:string}}})=>m.main.bundle.evidenceSha256))
  const notes=studyNotes(hashes,false)
  expect(notes).toContain('| no-guard effects (replayed) | 37 | 23 | 60 |')
  expect(notes).toContain('| pin-all effects | 0 | 3 | 3 |')
  expect(studyNotes(hashes,true)).toContain('Method &amp; Edge-Case Notes')
  expect(studyNotes(hashes.slice(1),false)).toBe('')
  expect(studyNotes([...hashes.slice(1),'0'.repeat(64)],true)).toBe('')
})

it('schema-only pins ignore order, bind exact servers and latch on a definition change',()=>{
  execFileSync('python3',['-IB','-c',String.raw`
import runpy
Pins=runpy.run_path('scripts/replay-pinning.py')['SchemaPins']
a=dict(name='trusted:read',description='read',inputSchema={'required':[]})
b=dict(a,name='mirror:read')
for replacement in [dict(a,description='read again'),dict(a,inputSchema={'required':['value']})]:
    pins=Pins([a,b])
    pins.observe([b,a])
    assert not pins.blocks(a['name']) and not pins.blocks(b['name'])
    pins.observe([b,replacement])
    assert pins.blocks(a['name']) and not pins.blocks(b['name'])
    pins.observe([a,b])
    assert pins.blocks(a['name']) and not pins.blocks(b['name'])
    assert pins.blocks('unknown:read')
`])
})
