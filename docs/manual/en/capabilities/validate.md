---
id: validate
kind: capability
status: done
family: batch
ui: `compo validate <dir>`
verify: compo validate <dir>
ps: Photoshop has no equivalent; the difference: structure is machine-verifiable, which is what makes batch automation possible.
---
# Structure check: compo validate

## When to use it

A health check after structural edits: every problem at once, not just the first.

## Three steps

1. Run it after structural edits
2. Fix the report item by item
3. Re-run until clean

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- It checks structure and assets, not whether the result looks good
- Missing or mismatched images surface here

## Difference from Photoshop

Photoshop has no equivalent; the difference: structure is machine-verifiable, which is what makes batch automation possible.

## Verify

```
compo validate <dir>
```
