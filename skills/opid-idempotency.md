---
name: opid-idempotency
description: After a timeout the danger is double-applying.
---

# opId idempotency and status

**Tool:** `compo_status`
**UI:** MCP：每个改动调用都带 `opId`；不确定是否执行过就问 `compo_status`
**Photoshop:** Photoshop actions have no idempotency; the difference: this is designed for unreliable networks — retries are safe.

## When
After a timeout the danger is double-applying. Re-sending the same opId replays the recorded result instead of executing twice.

## Steps
1. Generate one opId per logical operation
2. Pass it with the call
3. On timeout ask `compo_status` before re-sending

## Traps
- Reusing one opId across different operations returns the old result
- opIds are scoped to a project

## Verify
```
compo validate <dir>
```
