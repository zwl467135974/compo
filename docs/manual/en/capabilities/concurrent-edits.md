---
id: concurrent-edits
kind: capability
status: done
family: layers-blend
tool: compo_apply
ui: the 「外部修改」 merge dialog and the undo history after a sync
verify: compo validate <dir>
ps: Photoshop's external-change warning; the difference: compo merges the document per layer and names a real conflict instead of making the owner choose the whole file.
---
# Concurrent edits: two hands, one document

## When to use it

When the editor is open while an agent writes the same project through `compo_apply`. The old choice was whole-document: adopt the disk version and lose the owner's unsaved edits, or keep the owner's version and overwrite the agent at the next save. The editor now merges the write per layer.

## Three steps

1. Let the agent's batch land. The editor notices the manifest move and reads the disk version without reloading the document
2. Read the 「外部修改」 dialog: agent-only layers and fields are adopted, owner-only edits stay, and a layer both hands changed is named with two choices
3. Choose 「保留我的」 or 「采用 agent 的」 for each real conflict, press merge, then use the undo history to reject the whole sync if the result is wrong

## Parameters

- A layer changed only on disk is adopted; a layer changed only in the editor stays
- Different fields on the same layer merge: opacity can stay from the owner while the agent's mask lands
- The same field is a conflict named by layer and field; the owner's value is the default
- A layer the agent removed while the owner changed is a named removal conflict; the owner can keep it
- A layer the owner painted in this session while the agent wrote its image or mask file is a pixel conflict, not a silent overwrite. Choosing agent drops the session paint; choosing mine lets the next save write it back
- The order of the same layers is merged too; two different reorders are named as a stack-order conflict
- The sync is one undo step. Undo restores the pre-sync manifest and, when the old pixels were cached, writes them back; redo adopts the external state again
- A save that lands while an agent batch is running makes the batch compare and retry on the new manifest instead of silently dropping the save

## Traps

- The dialog's 「全部保留我的」 is explicit: it ignores that external write and the next save writes the owner's version
- A conflict dialog can stay open while another external write lands; the next watch pass reads the newest manifest
- Pixel files that were never decoded in the editor cannot be restored byte-for-byte by undo; the manifest and all cached pixels still follow the chosen side
- Reconcile is per layer, but a document canvas resize, paths, swatches or guides can still be a document-level conflict
- Browser UI tests that edit a project must use `tmp/scratch-portrait.compo`; autosave is real

## Difference from Photoshop

Photoshop's external-change choice is normally a whole-document decision. Here the owner keeps their unsaved layer while accepting the agent's new layer, and a conflict is a named row with a reversible sync entry.

## Verify

```
compo validate <dir>
```

After a sync, read the history label `同步外部修改`; undo removes the adopted layer or field, and a later save makes that rejection durable.
