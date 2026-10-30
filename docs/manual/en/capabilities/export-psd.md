---
id: export-psd
kind: capability
status: done
family: files
tool: compo_export_psd
ui: 文件 › 导出… → 格式选「PSD（分层交付）」；agent 用 `compo export-psd`
verify: compo export-psd <dir> -o /tmp/manual-export.psd
ps: Same as Photoshop’s Save As PSD; the difference: text and adjustments keep their pixels but lose editability.
---
# Export PSD

## When to use it

Hand the project back to Photoshop or downstream: layers, groups, masks and blend modes survive.

## Three steps

1. File › Export… → PSD
2. Pick a path and export
3. Open it in Photoshop and check groups and masks

## Parameters

No standalone parameters — use the tool options bar or the menu value.

## Traps

- Text layers rasterize — they are no longer editable in PS
- Adjustments export as pixel layers; the parameters are gone

## Difference from Photoshop

Same as Photoshop’s Save As PSD; the difference: text and adjustments keep their pixels but lose editability.

## Verify

```
compo export-psd <dir> -o /tmp/manual-export.psd
```
