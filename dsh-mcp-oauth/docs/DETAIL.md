# MCP OAuth

Connects DeepSeek Harness to MCP servers that require an interactive OAuth 2.1
sign-in. The agent starts the browser login, tokens stay in the macOS Keychain,
and the server's tools appear as `mcp__<serverName>__<tool>`.

## What it does

- **Discovery.** Reads the MCP server's `401` challenge, its protected-resource
  metadata (RFC 9728) and the authorization server metadata (RFC 8414 or OIDC).
  The resource and issuer are checked before code exchange or refresh.
- **Sign-in on request.** The `<serverName>_mcp_auth` tool runs `login`, reports
  `status`, or forgets the grant with `logout`. The password is typed only in
  the browser.
- **Keychain storage.** One generic-password item per server, written through
  `security -i` on stdin (never argv). Configuration and logs carry item names,
  URLs and error codes only.
- **Refresh before expiry.** The access token is refreshed inside a configurable
  window before a request. HTTP 401 triggers one retry with a fresh token.
  HTTP 403 is reported directly.
- **Clear failure states.** A rejected refresh keeps the tools registered and
  returns "sign in again" instead of failing silently; unreachable server,
  expired refresh and revoked client have distinct codes.

## Usage

Add one row per MCP server to the profile patch:

```yaml
- insert:
    - id: mcp-example-oauth
      name: "dsh-mcp-oauth"
      config:
        serverName: example
        url: https://mcp.example.com/mcp
        clientId: public-client-id
        scopes: [openid, offline_access]
        callbackPort: 8766
        keychain:
          service: dsh-mcp-oauth
          account: example
```

The bundled patch ships this row disabled; replace the endpoint and client id,
then remove `disabled` (or override the row in the profile patch). After
activation the agent can call `example_mcp_auth {action:"login"}`.

## Limitations

- macOS only: the Keychain is reached through `/usr/bin/security`.
- The OAuth client must be public (PKCE, no secret) and must register
  `http://127.0.0.1:<callbackPort>/callback`.
- Concurrent login calls on one instance share the sign-in. A separate
  listener on the callback port causes `port_busy`.
- Revoking the client is an administrator action in the authorization server.
