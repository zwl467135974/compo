---
id: psd-import
kind: capability
status: done
family: files
ui: 文件 › 导入图像…，选 .psd / .psb；大文件会先问「拼合为单层 / 完整导入所有图层」
verify: compo validate <dir>
ps: Same as Photoshop’s Open; the difference: import **appends to the current project** instead of replacing the document, and the composite becomes its own anchor layer.
---
# PSD/PSB import

## When to use it

Take over someone else’s PSD while keeping layers, groups, masks, adjustments and layer styles.

## Three steps

1. File › Import Image… and pick the PSD
2. Above 120 MB, choose full import or flattened
3. Read the conversion report for anything skipped

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- A few pattern-overlay and gradient-stroke combinations are unsupported — the report lists them
- PSB supports 8-bit and 32-bit; other depths are rejected

## Difference from Photoshop

Same as Photoshop’s Open; the difference: import **appends to the current project** instead of replacing the document, and the composite becomes its own anchor layer.

## Verify

```
compo validate <dir>
```
