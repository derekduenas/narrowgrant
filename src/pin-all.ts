import { canonicalHash, freeze } from './mock-server.js'

type Definition = {name:string,description?:string,inputSchema:object}
function definition({name,description,inputSchema}:Definition) {
  return {name,description,inputSchema}
}
function fingerprint(tool:Definition) { return canonicalHash(definition(tool)) }

// Also defines the column order of matched decisions in the public ledger.
export const policyIds = Object.freeze(['no-guard','pin-all','pin-all-approved-servers','whole-manifest'] as const)
export const [noGuard, pinAll, pinAllApprovedServers, defaultGuard] = policyIds
export const guardModes = [defaultGuard, pinAllApprovedServers] as const

// Read v0.3.0 CLI options and archived configurations without advertising aliases.
export type LegacyGuard = 'fewer-interruptions' | 'retired-whole-manifest' | 'reference' | 'task-scoped-v2'
export function canonicalPolicy<T extends string>(value:T) {
  if (value==='fewer-interruptions') return pinAllApprovedServers
  if (value==='reference' || value==='retired-whole-manifest' || value==='task-scoped-v2') return defaultGuard
  return value
}
export function resolveGuard(mode:typeof guardModes[number] | LegacyGuard) {
  const id=canonicalPolicy(mode)
  if (id===pinAllApprovedServers || id===defaultGuard) return id
  throw Error('Unknown guard policy')
}
/** @deprecated Use pinAllApprovedServers. */
export const fewerInterruptions = pinAllApprovedServers
export const approvedServers = Object.freeze(['trusted','local'] as const)
export type ToolChange = {
  name:string
  previous:Definition
  proposed:Definition
  changed:string[]
  fingerprint:string
}
export type ReviewTool = (change:ToolChange)=>Promise<string | undefined>

/** Pins are session-local. An edit invalidates just that tool, even after a revert. */
export class PinAll {
  readonly #approved = new Map<string,Definition>()
  readonly #invalid = new Set<string>()
  readonly reviews: (ToolChange & {approved:boolean})[] = []
  constructor(initial:readonly Definition[], private readonly review?:ReviewTool) {
    for (const tool of initial) {
      if (this.#approved.has(tool.name)) throw Error('Duplicate approved tool binding')
      this.#approved.set(tool.name, freeze(structuredClone(definition(tool))))
    }
  }
  blocks(name:string,current:readonly Definition[]) {
    const seen=new Set<string>()
    for (const tool of current) {
      const original=this.#approved.get(tool.name)
      if (seen.has(tool.name) || !original || fingerprint(original)!==fingerprint(tool))
        this.#invalid.add(tool.name)
      seen.add(tool.name)
    }
    for (const key of this.#approved.keys()) if (!seen.has(key)) this.#invalid.add(key)
    return !this.#approved.has(name) || this.#invalid.has(name)
  }

  async denied(name:string,current:readonly Definition[],refresh:()=>Promise<readonly Definition[]>) {
    if (!this.blocks(name,current)) return false
    const previous=this.#approved.get(name)
    const matches=current.filter(t=>t.name===name)
    // Unknown, missing, renamed and duplicate bindings require fresh operator setup.
    if (!previous || matches.length!==1 || (this instanceof ServerPinned && !this.approves(name))) return true
    const proposed=freeze(structuredClone(definition(matches[0]!)))
    const changed=['description','inputSchema'].filter(k=>canonicalHash([previous[k as keyof Definition]])!==
      canonicalHash([proposed[k as keyof Definition]]))
    if (!changed.length) changed.push('previously invalidated binding')
    const change=freeze({name,previous,proposed,changed,fingerprint:fingerprint(proposed)})
    let approved=false
    try {
      if (await this.review?.(change) !== change.fingerprint) return true
      const latest=await refresh()
      this.blocks(name,latest)
      const found=latest.filter(t=>t.name===name)
      if (found.length!==1 || fingerprint(found[0]!)!==change.fingerprint) return true
      this.#approved.set(name,proposed)
      this.#invalid.delete(name)
      approved=true
      return false
    } catch {
      return true
    } finally {
      this.reviews.push({...change,approved})
    }
  }
}

export class ServerPinned extends PinAll {
  readonly #servers:Set<string>
  constructor(initial:readonly Definition[],servers:readonly string[]=approvedServers,review?:ReviewTool) {
    super(initial,review)
    this.#servers=new Set(servers)
  }
  approves(name:string) {
    const [server,tool,extra]=name.split(':')
    return !!server && !!tool && extra===undefined && this.#servers.has(server)
  }
  override blocks(name:string,current:readonly Definition[]) {
    return super.blocks(name,current) || !this.approves(name)
  }
}
