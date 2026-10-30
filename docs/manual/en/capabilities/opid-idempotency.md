---
id: opid-idempotency
kind: capability
status: done
family: batch
tool: compo_status
ui: MCP：每个改动调用都带 `opId`；不确定是否执行过就问 `compo_status`
verify: compo validate <dir>
ps: Photoshop actions have no idempotency; the difference: this is designed for unreliable networks — retries are safe.
---
# opId idempotency and status

## When to use it

After a timeout the danger is double-applying. Re-sending the same opId replays the recorded result instead of executing twice.

## Three steps

1. Generate one opId per logical operation
2. Pass it with the call
3. On timeout ask `compo_status` before re-sending

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Reusing one opId across different operations returns the old result
- opIds are scoped to a project

## Difference from Photoshop

Photoshop actions have no idempotency; the difference: this is designed for unreliable networks — retries are safe.

## Verify

```
compo validate <dir>
```
