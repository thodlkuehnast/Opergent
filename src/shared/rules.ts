// Permission rules in Claude Code's notation: "Tool" allows every use of a
// tool, "Tool(content)" only some. For commands the content is the command,
// and a trailing ":*" means "every command that starts like this", e.g.
// Bash(npm test:*). Web pages use WebFetch(domain:example.com).

export const COMMAND_TOOLS = ['Bash', 'PowerShell'] as const

const RULE = /^([A-Za-z][\w-]*)(?:\(([^\n]+)\))?$/
const MAX_RULE_LENGTH = 500

export interface ParsedRule {
  tool: string
  content: string | null
}

export function parseRule(rule: string): ParsedRule | null {
  if (typeof rule !== 'string' || rule.length > MAX_RULE_LENGTH) return null
  const match = RULE.exec(rule.trim())
  if (!match) return null
  if (match[2] === undefined) return { tool: match[1], content: null }
  // "Tool()" or "Tool( )" is no rule: it must not turn into "every use of the tool".
  const content = match[2].trim()
  return content ? { tool: match[1], content } : null
}

export function formatRule(tool: string, content?: string | null): string {
  return content ? `${tool}(${content})` : tool
}

export function isCommandTool(tool: string): boolean {
  return (COMMAND_TOOLS as readonly string[]).includes(tool)
}

/** A rule a persona may keep: a command rule for Bash or PowerShell. */
export function isCommandRule(rule: string): boolean {
  const parsed = parseRule(rule)
  return parsed !== null && isCommandTool(parsed.tool)
}

/** A rule a topic may keep: anything but commands, which belong to a persona. */
export function isTopicRule(rule: string): boolean {
  const parsed = parseRule(rule)
  return parsed !== null && !isCommandTool(parsed.tool)
}

/**
 * Quick check whether a rule could cover a command. It only decides whether
 * the app asks at all; Claude Code checks the rule again, also for commands
 * chained with && or ;.
 */
export function ruleMayCover(rule: string, tool: string, command: string): boolean {
  const parsed = parseRule(rule)
  if (!parsed || parsed.tool !== tool) return false
  if (parsed.content === null) return true
  const cmd = command.trim()
  if (parsed.content.endsWith(':*')) {
    const prefix = parsed.content.slice(0, -2).trim()
    return prefix.length > 0 && cmd.startsWith(prefix)
  }
  return cmd === parsed.content
}

/** Plain words for a rule, e.g. “commands that start with npm test”. */
export function describeRule(rule: string): string {
  const parsed = parseRule(rule)
  if (!parsed) return rule
  const { tool, content } = parsed
  if (isCommandTool(tool)) {
    if (content === null) return `every ${tool} command`
    if (content.endsWith(':*')) return `commands that start with “${content.slice(0, -2).trim()}”`
    return `the command “${content}”`
  }
  if (tool === 'WebFetch') {
    if (content?.startsWith('domain:')) return `web pages on ${content.slice('domain:'.length)}`
    return content ? `web pages: ${content}` : 'all web pages'
  }
  if (tool === 'WebSearch') return 'web searches'
  return content ? `${tool} for ${content}` : `the tool ${tool}`
}

/** Cleans a list of rules from the window: valid, no duplicates, in order. */
export function cleanRules(raw: unknown, keep: (rule: string) => boolean): string[] {
  if (!Array.isArray(raw)) return []
  const result: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const rule = value.trim()
    if (rule && keep(rule) && !result.includes(rule)) result.push(rule)
  }
  return result
}
