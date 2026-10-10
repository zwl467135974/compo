# Writing compo projects (for AI agents and scripts)

[English](writing-compo-files.md) | [中文](writing-compo-files.zh-CN.md)

A compo project (`.compo`) is a folder of PNG layer images plus a
`manifest.json`. Anything that can write files can build or edit one, and the
compo editor updates the open canvas as the files change. No plugin or API is
involved. The schema lives in [format.md](format.md); this page is the
write-side contract.

## Try it

1. Open a project in the compo editor (`npm run gui`, save/open a canvas).
2. Ask an AI agent that can edit files on your machine:
   > Read docs/writing-compo-files.md in the compo repo, then design a moody
   > night scene in <project dir>. Work in steps, one or two layers at a time.
3. Watch the canvas — each write lands within ~1.5 seconds.

## The package

```
scene.compo/
├── manifest.json
└── images/
    ├── sun.png           a layer's pixels
    └── sun.mask.png      its mask (optional, grayscale: white = reveal)
```

## Rules that matter

Break one of these and the editor refuses the file (the open canvas stays as
it was):

- **Valid JSON, valid schema.** `format: "compo-project"`, `version: 1|2`,
  every layer `id` unique, every referenced image present under `images/`.
- **Atoms first.** Write any new or changed PNGs into `images/` BEFORE the
  manifest, then write the manifest atomically: write `manifest.json.tmp` and
  rename it over `manifest.json`. A rename is atomic — readers see either the
  old or the new manifest, never a torn one.
- **Layer ids are identities.** Keep them stable when editing an existing
  layer — overwrite its PNG (same path) and the layer updates in place, same
  stack position. Don't reuse ids of removed layers.
- **The render is deterministic.** Blend modes and adjustments follow
  [format.md](format.md) exactly; `compo render` from the CLI produces the
  authoritative flattened PNG. Verify your work with `compo probe`
  (exact pixels / region stats) instead of a vision model.
- **Mutations through ops.** `compo apply <dir> <ops.json>` (or the MCP
  `compo_apply` tool) validates the whole result and saves atomically — a bad
  batch changes nothing. Hand-writing manifest.json is allowed but risky.

## What the open editor does

- It polls the manifest about twice a second and adopts external changes
  within ~1.5 s when the human has no unsaved edits (zoom/scroll/selection
  survive; undo history resets, like reopening).
- **If the human has unsaved edits, the editor asks** — it never replaces
  their work silently. Cancel keeps their version; the external change is
  ignored until the next external write.
- A write that fails to load is ignored until the next change — a mistake you
  then fix will still show up.
- Changes are noticed from the manifest contents and image files. If you
  replace an image with one of exactly the same byte size, also touch the
  manifest (e.g. rename the layer).

## Masks, adjustments, groups, effects

- Attach a mask with `"mask": { "file": "<id>.mask.png", "enabled": true,
  "linked": true }` — grayscale, white reveals, same size as the layer image.
- Adjustment layers carry `"adjustment": { "type": ..., ... }` and affect
  everything below them (inside their group). All 11 kinds and their ranges
  are in [format.md](format.md).
- Groups: `"isGroup": true` marker + children with `"parentId"` right above
  it; group opacity multiplies into every child (pass-through).
- Layer effects, clipping (`clipTo`), the op surface (`importImage`, `fill`,
  `replaceImage`, …): see [format.md](format.md).
