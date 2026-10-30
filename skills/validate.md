---
name: validate
description: A health check after structural edits: every problem at once, not just the first.
---

# Structure check: compo validate

**UI:** `compo validate <dir>`
**Photoshop:** Photoshop has no equivalent; the difference: structure is machine-verifiable, which is what makes batch automation possible.

## When
A health check after structural edits: every problem at once, not just the first.

## Steps
1. Run it after structural edits
2. Fix the report item by item
3. Re-run until clean

## Traps
- It checks structure and assets, not whether the result looks good
- Missing or mismatched images surface here

## Verify
```
compo validate <dir>
```
