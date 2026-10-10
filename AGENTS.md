# Notes for AI agents editing compo projects

[English](AGENTS.md) | [中文](AGENTS.zh-CN.md)

compo projects are designed for you: a folder with `manifest.json` + `images/`.
Read `docs/format.md` for the schema. These rules keep your edits safe.

## Editing a project

1. **Mutate through ops, never by rewriting manifest.json by hand.**
   `compo apply <dir> <ops.json>` validates the full result and saves
   atomically; a bad batch changes nothing. The MCP server's `compo_apply`
   is the same thing.
2. **Reference layers by id.** Ids are stable across renames. Don't reuse ids
   of removed layers within one session — they may live in undo/history of
   external editors.
3. **Bring pixels in with `addLayer.imageSource`** (copies into
   `images/<id>.png`). Share one asset across layers via `importImage` +
   `imageFile`; swap a layer's pixels with `replaceImage` (its id survives).
   Masks come from `setMask` — `source` to import, or `fill` to synthesize
   rects/ellipses (luma = reveal strength). Never reference files outside the
   project — the loader's path jail will reject them.
4. **Adjustment-layer opacity = strength.** Prefer a masked adjustment layer
   over baking pixels; masks and strengths stay editable and reversible.

## Verifying your work

5. **Verify with `compo probe`, not by eyeballing.** Points give exact RGBA;
   regions give mean/min/max/coverage. Probing beats vision models for
   alignment/coverage/color questions and costs nothing.
6. A good loop is: `apply → render → probe → adjust → probe`. Keep the probe
   points stable across iterations so numbers are comparable.
7. **Run `compo validate` after structural edits** if you touched anything
   unusual — the error lists every issue at once.

## Working on compo itself

- `npm run typecheck` before committing; `npm test` must stay green.
- The engine is deliberately dependency-light: `@napi-rs/canvas` (Skia) for
  pixels, MCP SDK for the agent surface. Keep new deps proportional to value.
- Changes to what gets saved in `manifest.json` mean a format version bump and
  a docs/format.md update in the same commit.
- Docs are bilingual: the English file is canonical, each with a `*.zh-CN.md`
  sibling (README, docs/, AGENTS, case writeups). Both versions change in the
  same commit.
- Match the surrounding code style; comments explain constraints, not narration.
