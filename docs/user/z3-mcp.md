# Connect an external agent to a thread's tools

A [commons](./share-with-people.md), an environment you share with people, accepts no outside agents, because it could not tell whose work they start. Connect the agent to your own environment, which can reach the commons through your link.

An agent running outside T3 Code can use the environment's MCP tools in an existing
thread. Configure a Streamable HTTP MCP connection to the server's `/mcp` endpoint
with these headers:

```text
Authorization: Bearer <environment-access-token>
X-T3-Thread-Id: <thread-id>
```

On the server host, issue an access token with
`t3 auth session issue --label chief --ttl 30d --token-only`. Use the same T3 home
as the running server. The token needs `orchestration:operate`; the CLI currently
issues administrative access. Selecting a thread controls where tools act, but
does not restrict the token's access to that thread.

No T3-managed provider session is required. The connection keeps working after
server restarts by reconnecting with the same headers. Revoking or expiring the
client token removes MCP access too. Pinning the thread is optional and has no
effect on authentication.

Browser and device tools follow the selected project's agent-access settings.
Browser previews also require a connected desktop client capable of hosting them.
Serve HTML artifacts at a URL that the desktop client can reach, then open that
URL with `preview_open`. The connection gets the same tools as a provider in
that thread (orchestration, worktree, pull requests, browser and device), and
acts with that thread's permission modes. It adds no notification tools. External clients can use `thread_post_message` to post
an assistant message without starting a turn. Retry with the same text and `deliveryId`.

See [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
