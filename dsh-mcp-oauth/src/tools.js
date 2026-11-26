/**
 * Bridge between MCP tool descriptors and DSH `ToolDefinition`s.
 *
 * The public name contract is copied from `@deepseek-ai/dsh-mcp-client`
 * (`publicToolName`): `mcp__<serverName>__<rawName>`, normalized to the DeepSeek
 * function-name alphabet, with a 12-hex identity suffix when normalization or
 * truncation changed the name. Keeping the algorithm identical means the same
 * MCP server yields the same model-facing names under either bridge.
 *
 * @module dsh-mcp-oauth/tools
 */

import { createHash } from 'node:crypto'

const MAX_PUBLIC_NAME_LENGTH = 64
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/gu
const HASH_LENGTH = 12

/** Allowed `serverName` values; kept below the public name budget. */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/u

/**
 * Derive the model-facing name of one MCP tool.
 * @param {string} serverName - configured namespace.
 * @param {string} rawName - the MCP server's own tool name.
 * @returns {string} the public tool name.
 */
export function publicToolName(serverName, rawName) {
  const joined = `mcp__${serverName}__${rawName}`
  const normalized = joined.replace(INVALID_NAME_CHARS, '_')
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized
  const hash = createHash('sha256').update(`${serverName}\u0000${rawName}`).digest('hex').slice(0, HASH_LENGTH)
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`
}

/**
 * Flatten MCP content blocks into text for the DSH result renderer.
 * @param {unknown} content - MCP `content` array or a single block.
 * @returns {string} newline-joined text.
 */
export function textFromContent(content) {
  if (content === undefined || content === null) return ''
  const blocks = Array.isArray(content) ? content : [content]
  /** @type {string[]} */
  const parts = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') {
      parts.push(String(block))
      continue
    }
    const typed = /** @type {Record<string, any>} */ (block)
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    } else if (typed.type === 'image') {
      parts.push(`[изображение ${typeof typed.mimeType === 'string' ? typed.mimeType : 'image'}]`)
    } else if (typed.type === 'resource' && typed.resource !== null && typeof typed.resource === 'object') {
      if (typeof typed.resource.text === 'string') parts.push(typed.resource.text)
      else if (typeof typed.resource.uri === 'string') parts.push(typed.resource.uri)
      else parts.push('[ресурс]')
    } else if (typed.type === 'resource_link' && typeof typed.uri === 'string') {
      parts.push(typed.uri)
    } else {
      parts.push(JSON.stringify(typed))
    }
  }
  return parts.join('\n')
}

/**
 * Build the DSH definition for one MCP tool.
 * @param {{serverName: string, tool: Record<string, any>,
 *   call: (rawName: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, any>>}} options
 * @returns {Record<string, any>} a ToolDefinition.
 */
export function createMcpToolDefinition(options) {
  const { serverName, tool } = options
  const rawName = String(tool.name)
  const description = typeof tool.description === 'string' && tool.description.trim().length > 0
    ? tool.description.trim()
    : `Инструмент MCP-сервера "${serverName}": ${rawName}`
  const parameters = tool.inputSchema !== null && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
    ? tool.inputSchema
    : { type: 'object', properties: {} }
  return {
    name: publicToolName(serverName, rawName),
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        properties: {
          content: { type: 'array', items: {} },
          structuredContent: {},
        },
        required: ['content'],
        additionalProperties: false,
      },
      /**
       * Render the canonical result for the chat surface.
       * @param {unknown} _args - call arguments (unused).
       * @param {any} value - the value returned by `execute`.
       * @returns {Array<{type: 'text', text: string}>} text blocks.
       */
      render(_args, value) {
        const text = textFromContent(value?.content)
        return [{ type: 'text', text: text.length === 0 ? 'OK' : text }]
      },
    },
    /**
     * Execute one MCP tool call.
     * @param {unknown} args - model arguments.
     * @param {{signal: AbortSignal}} execution - DSH execution context.
     * @returns {Promise<{content: unknown[], structuredContent?: unknown}>} canonical value.
     */
    async execute(args, execution) {
      const input = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? /** @type {Record<string, unknown>} */ (args)
        : {}
      const result = await options.call(rawName, input, execution?.signal)
      if (result?.isError === true) {
        const text = textFromContent(result.content)
        throw new Error(text.length === 0 ? `MCP tool "${rawName}" reported an error` : text)
      }
      const content = Array.isArray(result?.content) ? result.content : []
      return {
        content,
        ...(result?.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
      }
    },
  }
}
