# Adopting an existing MCP server

Anvil's usual direction is spec → surfaces. `anvil adopt` is the other one: a
server is already serving tools to agents, and the question is what those tools
actually mean.

```bash
anvil adopt https://example.com/mcp --header 'Authorization: Bearer ${TOKEN}' --out adopted/
anvil adopt "node ./my-server.js" --out adopted/       # stdio: a command line
```

Anvil reads each page of `tools/list` and creates one AIR operation per tool.
It never calls a tool or regenerates the provider's server. A repeated cursor,
more than 1,024 pages or an AIPlex `io.aiplex/truncated` report stops the
capture. Check the exit code before using the output. A failed capture
leaves any previous files in place.

Use `--json --out adopted/` to write the files and print one JSON report.
Its `digest` identifies the saved snapshot. The snapshot keeps tool titles
and declared input and output schemas. Anvil copies an advertised
`outputSchema` into `operation.output.schema` for review and leaves that
field absent when the server supplies no schema.

An HTTP endpoint must be the server's final URL: redirects are followed only
when they keep the request method (307, 308) and stay on the same scheme, host
and port (MCP SDK 1.32+), which keeps `--header` values from reaching a host
you didn't name.

## Why this is worth doing

MCP annotations can suggest whether a tool reads data, makes a destructive
change or can safely repeat a request. The API owner still needs to verify
those claims. A tool name alone says little about what a call will change.

Without annotations, Anvil classifies a tool as a **non-idempotent mutation
that requires confirmation and is never auto-retried**. The report counts
how often Anvil had to use this default.

```
4 of 4 tool(s) require confirmation; 4 are classified as mutations.
4 tool(s) carried no MCP annotations at all — those are classified
conservatively (mutation, confirm, never auto-retry) because the server states
no effect, idempotency, or confirmation semantics.
```

That second line is the useful one. It is not a complaint about the server; it
is a measurement of how much an agent has been guessing.

## What it writes

| File | What it is |
| --- | --- |
| `mcp-surface.json` | The content-addressed capture — tools, schemas, server identity, digest |
| `air.yaml` / `air.json` | One AIR operation per tool, with its safety classification |
| `capabilities.json` | Capability contracts derived from the adopted surface |
| `surface-signature.json` | The signature over the approved tools, for drift comparison |
| `adoption-plan.json` | What each mode would emit |

The digest excludes the endpoint address, so the same surface served from
staging and production has the same digest — which is what makes an adoption
comparable over time.

Then read it the ordinary way: `anvil inspect adopted/`.

## Modes

`--mode` records what an eventual build would emit. It does not change what
`adopt` captures.

- **`adopt`** (default) — reference the provider's endpoint directly. No server
  is generated.
- **`facade`** — Anvil's policy and runtime controls sit in front of the
  provider's server.
- **`replace`** — generate a fresh MCP server from the upstream API. Requires
  the upstream API source as well as the captured surface.

## Worked example: Moodle

Moodle publishes no OpenAPI. Its web services are one endpoint with a selector
— `POST /webservice/rest/server.php?wsfunction=…` — so all ~800 functions share
a single path, and Anvil's path-keyed model cannot hold them (importing a
Postman collection of them raises `postman_endpoint_collision` for every request
after the first).

The [`webservice_mcp` plugin](https://github.com/onbirdev/moodle-webservice_mcp)
solves the harder half: it reads Moodle's own `external_function_info()`
parameter and return descriptions and converts them to JSON Schema, one MCP tool
per function. Point Anvil at it:

```bash
anvil adopt 'https://moodle.example.com/webservice/mcp/server.php?wstoken=…' --out adopted/moodle
```

The endpoint's token stays out of the report — a query-carried credential is
never echoed back.

**What you will see is the point.** Every function comes back as an
unclassified mutation requiring confirmation — including `core_user_get_users`,
which is obviously a read. That is not Anvil being unhelpful. Moodle *declares*
read-vs-write in `db/services.php`:

```php
'core_user_get_users' => [
    'classname'   => '…',
    'type'        => 'read',        // ← read | write
    'capabilities'=> 'moodle/user:viewalldetails',
],
```

and the plugin's tool definition does not carry it. `type` and `capabilities`
map directly onto MCP's `readOnlyHint` and onto AIR's `auth.scopes`, so passing
them through would let every read classify correctly and every write carry its
required capability. Until then, conservative is the only honest answer, and the
adoption report says so out loud rather than quietly guessing.

If you want the full generated surface — CLI, MCP server, skill, and the four
client SDKs — rather than a classification of someone else's server, Moodle
needs a path per function. Give it one with a gateway rewrite
(`/moodle/{wsfunction}` → `?wsfunction={wsfunction}`) and compile the resulting
OpenAPI; that is the same synthetic-path device Anvil already uses to model
SOAP, where every operation also shares one endpoint.

## From review to execution

Every captured operation starts in the `generated` state. The adoption
directory contains review material. None of the adoption modes creates a
compiled SDK bundle, approves a tool or grants access.

For a reviewed MCP operation in a compiled bundle, the
[Branchyard gateway](branchyard.md#workload-adc-and-adopted-mcp-execution)
can call the original tool over Streamable HTTP. Configure the upstream
endpoint and authentication separately. The gateway checks the caller's
grant on each request.
