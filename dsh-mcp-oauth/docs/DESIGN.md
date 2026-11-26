# Design: OAuth for MCP servers

Goal: let DSH connect to MCP servers that only accept an interactive OAuth 2.1
sign-in, without putting tokens in configuration, profile files or logs, and
without forking `@deepseek-ai/dsh-mcp-client`.

## Facts that shaped the decision

- `@deepseek-ai/dsh-mcp-client` re-resolves a `${credential:REF}` template on
  **every** connection attempt (`src/connection.ts`, the `connectGeneration()`
  call to `binding.resolve(signal)`), and reacts to
  `credentials/reference-updated` by re-resolving and reconnecting
  (`src/connection.ts`, `requestCredentialRefresh()`). A rotated credential is
  therefore picked up without a restart.
- The only shipped credential provider, `@deepseek-ai/dsh-credentials-local`,
  stores values in a file under the harness home. The credentials seam leaves
  room for keyring-backed providers, but none ships.
- The MCP transport in the DSH installation already understands OAuth
  (`auth`, `OAuthClientProvider`, `StreamableHTTPClientTransport`), but a
  profile plugin cannot import packages from the application archive without
  duplicating the SDK.

## Options

| option | what it is | benefits | costs |
|---|---|---|---|
| **A. Own MCP client** | the plugin runs OAuth, stores tokens in the Keychain, sends `Authorization` on every request and registers tools itself | tokens stay in the Keychain; full control over 401 / refresh / revoked states; no runtime dependencies | more code: JSON-RPC and SSE are implemented here |
| B. `dsh-mcp-client` + credential template | the plugin writes `credential:<ref>`; the client substitutes `Bearer` | minimal code; template re-read on reconnect is proven | the shipped credential store is file-based, so tokens would land in a profile file; 401 and refresh failures surface as generic reconnect logs |
| C. Loopback proxy | `dsh-mcp-client` → local proxy → upstream, proxy injects the token | reuses the client; tokens stay in the Keychain | an extra hop and session/SSE pass-through; error states still go through the client's reconnect policy |

**Chosen: A.** B fails the Keychain-only requirement (not the reconnect one).
C adds a proxy for no gain: the same request path must be written anyway, while
the distinct "sign in again" states are lost.

## Components

```
index.js        plugin state machine, auth tool, MCP tool lifecycle
src/oauth.js    RFC 9728 → RFC 8414 discovery, PKCE S256, loopback callback,
                code exchange, refresh, error classification
src/mcp.js      Streamable HTTP JSON-RPC client: initialize, notifications,
                tools/list (cursor pagination), tools/call, JSON and SSE replies
src/keychain.js generic-password item per server, security -i on stdin
src/tools.js    mcp__<serverName>__<tool> naming and ToolDefinition adapter
src/errors.js   stable codes shared by the layers
```

## Behavior

### Discovery and sign-in

1. `POST` the MCP endpoint without a token → `401` with `WWW-Authenticate` →
   `resource_metadata` (RFC 9728).
2. Protected-resource metadata → `authorization_servers[0]`; authorization
   server metadata is read from `/.well-known/oauth-authorization-server` or the
   OIDC fallback, both with and without the issuer path inserted.
3. `login` creates a PKCE verifier/challenge, a random `state`, and a loopback
   listener on `127.0.0.1:<callbackPort>`; the browser opens the authorization
   endpoint.
4. The callback validates `state`, accepts `code` or `error`, answers with a
   small page and closes.
5. The code and resource are sent to the token endpoint; the grant is written to the
   Keychain; the MCP client connects and registers tools.

### Token storage

One generic-password item: `service` + `account=<serverName>`. The payload is
base64url(JSON): `v, issuer, resource, clientId, accessToken, refreshToken, expiresAt,
scope, tokenType, obtainedAt`. Writes go through `security -i` on stdin (never
argv) and are read back for verification.

### Refresh and failures

- Before a request, a token inside `refreshSkewMs` is refreshed single-flight.
- An HTTP 401 triggers one forced refresh and one retry.
- `invalid_grant` on refresh → `refresh_expired`; `invalid_client` or
  `unauthorized_client` → `client_revoked`; connection failures →
  `server_unreachable`.
- A rejected grant or client leaves registered tools in `reauth_required` until
  login. Network failures set `error` and allow a later call to retry.
- Restoring a grant checks its resource and client ID. Refresh also checks
  the stored issuer against discovery. Legacy grants without a resource
  binding require a new login.

### Tools

Public names follow the `dsh-mcp-client` contract: `mcp__<serverName>__<rawName>`,
`[A-Za-z0-9_-]`, at most 64 characters, with a 12-hex SHA-256 suffix when
normalization or truncation changes the name. `tools/call` results are exposed
as `{content, structuredContent?}` and rendered as text.

## Failure modes

- Callback port busy → `port_busy`, no state written.
- Browser never returns → `login_timeout` after `loginTimeoutMs`.
- Consent denied → `login_cancelled` with a local message. OAuth diagnostics stay out of status and tool results.
- Wrong `state` → the callback answers 400 and keeps waiting for the real one.
- Corrupted Keychain payload → loud error asking for a new sign-in.
- Tool-name conflict in the registry → partial registration is rolled back and
  the instance reports `tool_registration_failed`.

## Verification

`node --test`: local fake authorization server and fake MCP endpoint plus a
temporary macOS keychain. The suites check the PKCE challenge against the
verifier, code exchange, refresh before expiry, 401 → refresh → retry,
`invalid_grant`, `invalid_client`, an unreachable server, a busy callback port,
wrong `state`, SSE parsing, pagination, name normalization and that no token or
verifier text appears in logs or tool results. Live browser sign-in requires a real deployment and is
outside the automated suite.
