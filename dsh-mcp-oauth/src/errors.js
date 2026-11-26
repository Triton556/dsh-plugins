/**
 * Error vocabulary shared by the OAuth, Keychain and MCP layers.
 *
 * Every failure carries a stable `code` so the plugin, tests and the report can
 * tell "server is down" from "401", "refresh expired" and "client revoked".
 * Messages are owner-facing Russian text and never contain token values.
 *
 * @module dsh-mcp-oauth/errors
 */

/** Stable failure codes exposed in logs and tool results. */
export const ERROR_CODES = Object.freeze({
  /** The MCP server or authorization server cannot be reached. */
  SERVER_UNREACHABLE: 'server_unreachable',
  /** The MCP server answered 401 even after a refresh attempt. */
  UNAUTHORIZED: 'unauthorized',
  /** The refresh grant was rejected (`invalid_grant`): re-login is required. */
  REFRESH_EXPIRED: 'refresh_expired',
  /** The OAuth client itself was rejected (`invalid_client` / `unauthorized_client`). */
  CLIENT_REVOKED: 'client_revoked',
  /** No usable sign-in is stored; the login tool must run. */
  REAUTH_REQUIRED: 'reauth_required',
  /** The loopback callback port is already taken. */
  PORT_BUSY: 'port_busy',
  /** The authorization redirect did not come back in time. */
  LOGIN_TIMEOUT: 'login_timeout',
  /** The human declined the consent screen or the flow was cancelled. */
  LOGIN_CANCELLED: 'login_cancelled',
  /** RFC 9728 / RFC 8414 discovery failed or returned unusable metadata. */
  DISCOVERY_FAILED: 'discovery_failed',
  /** The token endpoint refused the request for another OAuth reason. */
  TOKEN_ERROR: 'token_error',
  /** The MCP endpoint answered with an HTTP or protocol error. */
  SERVER_ERROR: 'server_error',
  /** The MCP server reported a JSON-RPC level error. */
  MCP_ERROR: 'mcp_error',
  /** Tool names could not be registered in the DSH tool registry. */
  TOOL_REGISTRATION_FAILED: 'tool_registration_failed',
})

/** One classified plugin failure. */
export class McpOAuthError extends Error {
  /**
   * @param {string} code - one of {@link ERROR_CODES}.
   * @param {string} message - owner-facing description without secrets.
   * @param {{cause?: unknown, status?: number, oauthError?: string, hint?: string}} [options] - extra context.
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'McpOAuthError'
    this.code = code
    this.status = options.status
    this.oauthError = options.oauthError
    this.hint = options.hint
  }

  /** Message plus the actionable next step, used for tool results and logs. */
  get userMessage() {
    return this.hint === undefined ? this.message : `${this.message} ${this.hint}`
  }
}

/**
 * Narrow an unknown thrown value to {@link McpOAuthError}.
 * @param {unknown} value - caught value.
 * @returns {boolean} whether it is classified.
 */
export function isMcpOAuthError(value) {
  return value instanceof McpOAuthError
}

/**
 * Extract a short machine detail from a network failure without leaking a body.
 * @param {unknown} error - fetch or socket failure.
 * @returns {string} a code such as `ECONNREFUSED` or the error message.
 */
export function describeNetworkError(error) {
  if (error === null || typeof error !== 'object') return String(error)
  const code = /** @type {{code?: unknown, cause?: unknown}} */ (error).code
  if (typeof code === 'string') return code
  const cause = /** @type {{cause?: unknown}} */ (error).cause
  if (cause !== null && typeof cause === 'object') {
    const causeCode = /** @type {{code?: unknown}} */ (cause).code
    if (typeof causeCode === 'string') return causeCode
  }
  const name = /** @type {{name?: unknown}} */ (error).name
  return typeof name === 'string' ? name : 'network error'
}
