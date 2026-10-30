---
name: export-psd
description: Hand the project back to Photoshop or downstream: layers, groups, masks and blend modes survive.
---

# Export PSD

**Tool:** `compo_export_psd`
**UI:** 文件 › 导出… → 格式选「PSD（分层交付）」；agent 用 `compo export-psd`
**Photoshop:** Same as Photoshop’s Save As PSD; the difference: text and adjustments keep their pixels but lose editability.

## When
Hand the project back to Photoshop or downstream: layers, groups, masks and blend modes survive.

## Steps
1. File › Export… → PSD
2. Pick a path and export
3. Open it in Photoshop and check groups and masks

## Traps
- Text layers rasterize — they are no longer editable in PS
- Adjustments export as pixel layers; the parameters are gone

## Verify
```
compo export-psd <dir> -o /tmp/manual-export.psd
```
