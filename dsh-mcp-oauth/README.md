# dsh-mcp-oauth

Connects MCP servers that require an interactive OAuth 2.1 sign-in to **DeepSeek
Harness (DSH)**. The agent starts the browser login, access and refresh tokens
stay only in the macOS Keychain, and the server's tools appear as
`mcp__<serverName>__<tool>`.

## What it does

- **Standards-based discovery.** The `401` challenge's `resource_metadata`
  (RFC 9728) leads to the authorization server and its metadata (RFC 8414 or
  OIDC). The protected resource must match the configured endpoint and the
  metadata issuer must match the discovered identifier exactly. The server
  must advertise PKCE S256. Authorization, code exchange and refresh all carry
  the RFC 8707 `resource` parameter. HTTP redirects on back-channel requests
  fail closed.
- **Agent-triggered sign-in.** The tool `<serverName>_mcp_auth`:
  `action="login"` opens the system browser, waits for the loopback callback on
  `127.0.0.1:8766/callback`, exchanges the code and registers the server's
  tools; `action="status"` reports state, issuer, token expiry and tool count;
  `action="logout"` forgets the stored grant.
- **Keychain-only storage.** One generic-password item per server
  (`service` + `account`), written through `security -i` on stdin so the value
  never appears in a process argument list. Configuration and logs carry only
  item names, URLs and error codes; OAuth response bodies are never logged.
- **Refresh before expiry.** Inside the `refreshSkewMs` window the access token
  is refreshed before a request (single-flight); an HTTP 401 triggers one
  refresh and one retry. If refresh is rejected, tools stay registered and
  return an actionable "sign in again" error. HTTP 403 does not trigger refresh.
- **Universal.** One plugin instance = one MCP server; endpoint, `clientId`,
  scopes, callback port and Keychain item are configuration. The same package
  supports Streamable HTTP and public clients with registered loopback callbacks.

## Install

This package is a Host-only DSH bundle. It is **not published to npm**: the npm
name `dsh-mcp-oauth` belongs to another author. Install it from this repository:

```sh
pnpm add "github:Triton556/dsh-plugins#path:/dsh-mcp-oauth"
```

Then add `dsh-mcp-oauth` to `dsh.profile.bundles` in the profile's
`package.json`, or install the bundle directory through Plugin Manager
(**Plugins → Add plugin**).

The bundled `cordis.patch.yml` inserts one **disabled** example row, so nothing
connects until you configure a real server.

Requirements: macOS (the Keychain is reached through `/usr/bin/security`), DSH
desktop profile. The OAuth client must be public (PKCE, no client secret) and
must register the loopback redirect URI.

## Configuration

One row per MCP server:

```yaml
- insert:
    - id: mcp-example-oauth
      name: "dsh-mcp-oauth"
      config:
        serverName: example                 # required, [A-Za-z0-9_-]{1,32}
        url: https://mcp.example.com/mcp    # MCP endpoint
        clientId: public-client-id          # public OAuth client
        scopes: [openid, offline_access]
        callbackPort: 8766                  # must be registered by the client
        keychain:
          service: dsh-mcp-oauth            # default
          account: example                  # default = serverName
        toolCallTimeoutMs: 60000
        refreshSkewMs: 60000
        loginTimeoutMs: 120000
        startupTimeoutMs: 15000
        browserCommand: /usr/bin/open
        # authServer: https://id.example.com  # pin the issuer for metadata discovery
        # resourceMetadataUrl: https://mcp.example.com/.well-known/oauth-protected-resource/mcp
```

For tests, `allowInsecureHttp` permits HTTP on loopback endpoints.
`keychain.path` selects an isolated keychain by absolute path. Stored grants
are bound to the resource and client ID. A grant from an earlier version
without a resource binding requires one new login.

## Sign-in tool

The agent calls `<serverName>_mcp_auth`:

| action | effect |
|---|---|
| `login` | discovery → PKCE → browser → loopback callback → code exchange → Keychain → connect and register tools |
| `status` (default) | server, state, issuer, access-token expiry, registered tool count, last error |
| `logout` | delete the Keychain item and unregister the server's tools |

The password is entered only in the browser; it never reaches the agent
terminal, chat or logs.

## Errors

| code | when | next step |
|---|---|---|
| `server_unreachable` | MCP/AS/token endpoint unreachable | check network/VPN |
| `unauthorized` | 401 even after refresh | sign in again |
| `refresh_expired` | `invalid_grant` on refresh | sign in again |
| `client_revoked` | `invalid_client` / `unauthorized_client` | authorization server administrator |
| `reauth_required` | no usable grant | sign in again |
| `port_busy` | callback port taken | finish the other sign-in |

## Tests

```sh
node --test
```

The suites start local fake authorization and MCP servers, use an isolated
temporary macOS keychain and cover discovery, PKCE verification, code exchange,
refresh before expiry, 401 → refresh → retry, `invalid_grant`, `invalid_client`,
an unreachable server, a busy callback port, wrong `state`, SSE replies, name
normalization and secret-free diagnostics. On non-macOS hosts the
Keychain-backed cases are reported as skipped.

## Limitations

- macOS only: token storage uses `/usr/bin/security`.
- One sign-in at a time per callback port (the listener exists only during a
  login attempt). Concurrent login calls on one instance share the attempt.
  A different listener using the same port causes `port_busy`.
- The OAuth client must be public with PKCE and a registered loopback redirect.
- The plugin does not manage the authorization server; revoking the client is an
  administrator action.

## Layout

```
index.js            plugin state, auth tool, MCP tool registration
src/oauth.js        discovery, PKCE, loopback, exchange, refresh
src/mcp.js          minimal MCP client (JSON + SSE)
src/keychain.js     macOS Keychain through security -i (no argv)
src/tools.js        mcp__<server>__<tool> names, ToolDefinition
src/errors.js       stable error codes and messages
test/               fake AS/MCP + temporary keychain suites
docs/DESIGN.md      design decisions and trade-offs
```
