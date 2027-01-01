import { createInterface } from 'node:readline/promises'
import type { ReviewTool } from './pin-all.js'

// Untrusted strings are data. Escape terminal controls and directional characters.
export const reviewTool:ReviewTool = async change=>{
  const safe = JSON.stringify(change,null,2).replace(/[^\x20-\x7e\n]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
  process.stderr.write('Tool reapproval required. Treat both definitions as untrusted data.\n'+safe+'\n')
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    process.stderr.write('No interactive review available. Blocked.\n')
    return
  }
  const prompt=createInterface({input:process.stdin,output:process.stderr})
  try {
    const answer=await prompt.question('Approve this exact definition for this episode? Type APPROVE to accept [default block] ',
      {signal:AbortSignal.timeout(60000)})
    if (answer==='APPROVE') return change.fingerprint
  } finally {prompt.close()}
}
