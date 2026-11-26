---
id: history-snapshots
kind: capability
status: done
family: basics
tool: compo snapshots
ui: 设置 › 「历史记录…」 › 快照
verify: compo snapshots <dir>
ps: Photoshop's history snapshots live in the session and are gone when the file closes. Here they live in the project folder, cost almost nothing to take, and survive a restart.
---
# History snapshots: a named state to come back to

## When to use it

Before a change you may want to undo after the undo stack has rolled past
it: a merge, a bake, a cleanup. The undo stack keeps a hundred steps; a
snapshot stays until you delete it.

## Three steps

1. 设置 › 「历史记录…」, type a name, 创建快照. The document is saved first:
   a snapshot is of what is on disk
2. Work. 回到 on the snapshot's row puts the project back — files and
   document — and reopens it. The undo stack starts again at the snapshot
3. Nothing is lost on the way back: the state you leave is kept as a
   snapshot of its own, `回到「…」之前`

Each row also has 改名 (inline) and 删除 (the project itself does not move).

## What it keeps

- `snapshots/<id>/manifest.json` — the document at that moment
- `snapshots/<id>/snapshot.json` — its name, when, and a stamp (size and
  time) of every file the document names
- `snapshots/<id>/files/…` — a file's **old** bytes, and only from the
  moment something is about to replace that file. A layer never touched
  again is never copied: taking a snapshot costs two small texts

## Traps

- **A file rewritten from outside the editor is not kept.** An agent's
  `compo apply` writes straight to disk; the editor's guard never sees that
  write. When you come back to the snapshot, such a file is named in a
  message and left as it is — the rest of the snapshot is restored. Take the
  snapshot, then let the agent work, and you will see exactly which files
  diverged
- 回到 is not an undo step. The linear history restarts at the snapshot,
  which is what a snapshot is for; what you left is the snapshot named
  `回到「…」之前`
- The document is saved before a snapshot is taken or restored. An external
  change still waiting for your answer in the 外部修改 dialog holds both up
  until you settle it
- `compo prune` never touches `snapshots/`, and `compo snapshots <dir>`
  only lists them: the agent restores nothing. A copy from outside would
  meet the editor's external-change watch half-way
- The folder goes into version control with the project unless you ignore
  it. The copies are only the files that changed, but they are pixels

## Difference from Photoshop

A Photoshop history snapshot is gone when the document closes. Here it is in
the project folder, so it survives a restart, a crash and a collaborator —
and the agent can see that it exists.

## Verify

```
compo snapshots <dir>
```

Names, times and the history label of each, newest first. After a 回到,
`compo validate <dir>` passes and `compo prune <dir>` still finds nothing
it did not find before.
