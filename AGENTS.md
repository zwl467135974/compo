# Notes for AI agents editing compo projects

[English](AGENTS.md) | [中文](AGENTS.zh-CN.md)

compo projects are designed for you: a folder with `manifest.json` + `images/`.
Read `docs/format.md` for the schema. These rules keep your edits safe.

## Editing a project

1. **Mutate through ops, never by rewriting manifest.json by hand.**
   `compo apply <dir> <ops.json>` validates the full result and saves
   atomically; a bad batch changes nothing. The MCP server's `compo_apply`
   is the same thing. On MCP, pass `opId` with every mutating call: if your
   client times out, re-sending the SAME opId replays the recorded outcome
   instead of executing again (never double-applies), and `compo_status`
   answers whether a timed-out call ran before you re-send anything.
2. **Reference layers by id.** Ids are stable across renames. Don't reuse ids
   of removed layers within one session — they may live in undo/history of
   external editors.
3. **Bring pixels in with `addLayer.imageSource`** (copies into
   `images/<id>.png`). Share one asset across layers via `importImage` +
   `imageFile`; swap a layer's pixels with `replaceImage` (its id survives).
   Masks come from `setMask` — `source` to import, or `fill` to synthesize
   rects/ellipses (luma = reveal strength). Never reference files outside the
   project — the loader's path jail will reject them. 16-bit PNG / EXR
   sources stage as deep layers (format v5, bumped for you); verify HDR and
   precision work with `compo probe --deep` (float readout, values may
   exceed 1).
4. **Adjustment-layer opacity = strength.** Prefer a masked adjustment layer
   over baking pixels; masks and strengths stay editable and reversible.

## Verifying your work

5. **Verify with `compo probe`, not by eyeballing.** Points give exact RGBA;
   regions give mean/min/max/coverage. `stats` gives percentiles inside a
   mask and the signed difference against a reference layer; `profiles`,
   `tracks` and `fields` find an edge, a line and a direction. Probing beats
   vision models for alignment/coverage/color questions and costs nothing.
6. A good loop is: `apply → look → probe → adjust → probe`. Look with a
   `compo_render` view — a `rect` at a `scale`, `layers` alone (hidden ones
   too), a mask as `channel: "mask"` — it answers with the image itself;
   `compo_face_grid` ranks where a reference layer and the work differ. Keep
   the probe points stable across iterations so numbers are comparable.
7. **Run `compo validate` after structural edits** if you touched anything
   unusual — the error lists every issue at once.
8. **Read the reply — it is a receipt.** Every apply names the layers it
   touched, the layers it removed and the files it wrote, and carries per
   layer its bounds, coverage, mean colour and mask reveal (an ASCII map of
   a written mask, a thumbnail of a written layer). A layer that came out
   empty, or a mask that reveals the whole canvas, shows in the same turn
   as the op that made it — do not apply blind and move on.
9. **Look before a batch you cannot cheaply redo.** `compo_apply` with
   `dryRun: true, preview: true` runs the batch on a scratch copy and
   returns the result as an image; nothing is saved until you send it again
   without `dryRun`. And `null` in an `updateLayer` patch clears the field
   — that is how a clip is released (`{ "clipTo": null }`).
10. **Masks are ops too.** `refineMask` runs the editor's own kernels over
   a layer's mask, in place — `expand`, `smooth`, `shiftEdge`, `contrast`,
   `feather`, an edge-aware `guided` feather, and `snap` (within a radius
   the outline moves onto the image edges it reaches).
   `setMask { faceParse: { classes } }` takes a class of a parsed photo
   (`hair`, `skin`, `lEar`, …) as the mask. Parse in a box round the subject
   (`faceParse { id, rect }`): the model sees one 512² picture whatever the
   layer's size, and parsed whole a portrait loses an ear. The reply's ASCII
   map is the reveal — read it before trusting the edge.
11. **Locks and the owner's work are not advice.** Every op that would
   change a locked layer — pixels, mask, placement, existence — is refused,
   and so is a whole rewrite of a layer that is (or may be) the owner's:
   `removeLayer`, `replaceImage`, a swapped mask, `setStrokes`, a pass run
   over the whole layer. The error names the layer and the ways out. Read
   it: look at the layer, paint onto it if that will do, and add
   `force: true` to that one op only when the rewrite is meant. A layer
   with no `madeBy` is every layer older than the record — in a document
   the owner works in, assume it is theirs. A layer that is really yours is
   released once: `updateLayer { id, patch: { madeBy: "agent" }, force: true }`.
   The receipt's `madeBy` / `touchedBy` say whose layer you touched.
12. **Another hand may be in the document.** The editor merges an agent's
   write per layer: agent-only layers and fields apply, owner-only edits stay,
   and a real conflict is named in the `外部修改` dialog. A sync is one undo
   step, so the owner can reject it. On the agent surface, `applyOps` compares
   `manifest.json` again before committing and retries a batch when the
   editor saved underneath it; do not work around a retry error by rewriting
   the manifest yourself.
13. **Read the owner's corrections before any rule.** When the owner corrects
   your work by hand, the editor commits it as a revision and the apply reply
   says so under `review`. Call `compo_revisions` and look at each unread
   overlay — the owner's strokes drawn on the photo, with their note and the
   marks sent with it — then pass `read: ["r-…"]` with the batch that applies
   the rule. Until then a rule that would rewrite a protected layer is
   refused, `force` or not. Marks are for you too: answer them with
   `resolveMark` and a note on what you did; never remove one the owner
   wrote.

## Thinking budget

The model that works here thinks longest about the smallest things. These
rules are about effort, and each one can be checked against the transcript:

- **Scale the thinking to the stakes.** A changed assertion, a comment, a
  rename, a doc sync: act. Deliberate over a design decision, a change that
  crosses both engines, or a bug you have not reproduced — those only.
- **Decide once.** A design settled earlier — in this session or in the
  docs — is settled. Do not derive it again because the context was
  summarized; the notes and the commit messages hold the reasoning.
- **Test what you changed.** While iterating, run the one test file that
  covers the change (`npx tsx test/<name>.test.ts`). `npm run typecheck`
  and `npm test` are the gate before a commit — one run, not a loop.
  `.zcode/hooks/think-budget.mjs` refuses a second full run on an unchanged
  tree; prefix a command with `RETRY=1` when a run really must be repeated.
- **Read for what you need, once.** Grep for the symbol, read that range,
  act. Reading an unchanged file again is the sign that the plan is not
  decided yet — decide it.
- **Search with a budget.** A name, a file or a setting that two targeted
  searches do not find is a question for the owner, not a reason to sweep
  the disk.
- **Say what you are doing.** One line before a long step, one line after.
  A silent ten-minute turn reads as a hang, and the owner interrupts it.

## Which model does what: plan on one, execute on the other

The owner's standing instruction (2026-12-01; since 2026-12-02 the executing
turn runs as a subagent). GLM-5.4 plans and accepts; GLM-5.3-Flash executes.
Before any work that edits the repository, go by which one is running — the
system prompt names it, and `ListModels` marks the current row:

- **GLM-5.4 plans.** Investigate, decide, and write the work order: the files
  to change, what to change in each, the single test file to run, and what
  "done" means for each step — kept under `scratch/`. Prefer an order whose
  code is a patch: apply it in a throwaway worktree, compile, run the named
  tests green there, and let the order name the steps, the test files and the
  line each must print. 2a's order carried its code typed out and was wrong
  nine times, most of them transcription; 2b's was a patch and deviated
  nowhere. 5.4 does not execute it: hand the order to the executor — the
  `executor` subagent below, with the order's path as its task — and stop.
  Its report comes back to this session.
- **A dry run runs what the change can reach (decided 2026-12-08 under the
  owner's delegation: “我只要最正确的决策”).** The named test files are the
  floor. When the order touches a format version, a validator, a fallback
  rule, or anything that more than one file of the `test` script in
  `package.json` reads, the dry run in the throwaway worktree goes through
  the whole script — every command, one after another, not stopping at the
  first failure — and through every file a past change of that kind touched
  (`git log -S` finds the last format bump; `test/run-tests.ts` and
  `scripts/rust-validate-parity.mjs` each hold a hard-coded "version after
  the current one" that moves with `FORMAT_VERSION`). `npm test` stops at
  its first red file, so finding stale tests by the gate finds one a run:
  Unit 7a's acceptance spent three gate runs on two tests that one
  whole-chain run would have listed together. The acceptance's single gate
  run belongs to a tree that has already been through that.
- **The `executor` subagent executes — the default.** `.zcode/agents/executor.md`
  defines it. Its frontmatter names the model,
  `account:bigmodel-individual-coding-plan/GLM-5.3-Flash` — any
  `GLM-5.3-Flash` entry is this model (the idle plan and the highspeed card
  too; `GLM-5.3-FlashX` and `GLM-5.3` are other models), so moving it to
  another entry is an edit to that line — and `injectAgentsMd: true`, so this
  file is in its context. Its conversation is fresh, nothing of this one's, so
  the provider's refusal of a model switch inside a long session does not
  arise. A session discovers its agents when it starts: one opened before the
  definition existed does not see it ("Agent type 'executor' not found",
  measured 2026-12-02) — open a new session, or take the by-hand way below.
  Its model is the definition's; a subagent has no `ListModels`, so an order
  written for it does not ask for that check. A project-defined agent cannot
  set its own permission mode: its edits ask the owner as this session's mode
  asks. What it does with the order: carry it out step by step — only the
  files it names; where the code does not match the order, stop and report,
  unless the fix is small, evident and inside the files the order names (a
  mistyped anchor, a missing import): then make it, and write it down in the
  report, each one with what changed and why. A fix that reaches outside
  those files, changes what the order meant, or leaves a doubt is a stop.
  Never reinterpret the order, never weaken a test to make it pass; the
  single test files it names, never the full gate. No commit, no push. When
  the steps are done, it stops and reports — to 5.4, not to the owner, who is
  not shown a subagent's report: relay what matters.
- **By hand — the fallback.** The owner switches the session's model to
  GLM-5.3-Flash and points a fresh, short session at the order. That turn
  checks the model itself first — the system prompt and `ListModels` together
  — and then follows the subagent's rules above. A new session, because a
  model switch inside a long one is refused by the provider — measured
  2026-12-01: in a session of 439 messages (about 1.21 M characters) the
  first request on the new model carried the whole transcript, and the
  provider answered error 1210; of 60 requests, the 56 sent without the full
  body succeeded and the 4 sent with it failed.
- **Any other model at execution time — 5.4 included — prompts instead of
  executing:** say which model is current and that the order waits for
  GLM-5.3-Flash — the subagent, or the owner's switch. Execute anyway only
  when the owner insists.
- **GLM-5.4 accepts.** Once the executor has reported (or the owner has
  switched back): read the diff oneself (an executing turn's report says
  where to look; it is not a verification), run the gate once, check the
  running editor where the unit touches it, write the ledger, commit and
  push.
- **The accepting turn mends what the order broke at compile time.** The
  gate's typecheck runs only there — the executing turn runs single test
  files — so a type error or a compile error the order caused is first seen
  at acceptance. The accepting turn fixes that itself, names it in the
  ledger as the order's error, and runs the gate once on the mended tree. A
  failing test, or a design the order got wrong, is not that: it is a new
  order for the executing model, unless the owner says otherwise.

Why it is cut this way: a misread order pushed to `main` is the one mistake
that cannot be taken back quietly, so the executing turn never pushes; and a
report is not a verification, so acceptance reads the diff and runs the gate
itself. "GLM-5.3-Flash" is any `GLM-5.3-Flash` entry (the idle plan and the
highspeed card too) — `GLM-5.3-FlashX` and `GLM-5.3` are other models.
Execution is editing source, tests and docs; answering questions, reading,
and measuring under `scratch/` are planning and acceptance, and belong on
5.4. The ledger is acceptance. When the owner insists on a step being done on
the current model, do it that way and say so.

## Working on compo itself

- **Local reference:** the complete source of our primary reference
  (robbietilton/Compositor, MIT) — keep a local clone at
  `../Compositor-ref` (sibling of this checkout — see the layout block
  below). Consult it BEFORE hand-designing Photoshop-parity behavior —
  its algorithms, UX and naming are the executable spec (the PSB field
  widths, the four-corner DistortWarp, the multi-scale PatchMatch fill in
  `editor/src/patchfill.ts`, the guided-matte refine in `editor/src/smart.ts`
  and the lens-distortion kernel in `src/adjustments.ts` all came from it).
- **Second reference — PhotoCraft** (a blobless clone of
  storytold/photocraft at `../photocraft-ref`, MIT/Apache-2.0, Rust): an
  AI-generated clean-room
  Photoshop clone, alpha quality — read it as a *spec*, never as a
  dependency, and verify against real files before trusting a behavior.
  Uniquely useful: `crates/psd` (full PSD-ecosystem codecs — abr/atn/aco/
  grd/patterns — plus a PSD/PSB writer; second opinion next to Compositor),
  `crates/compose` (33 blend modes incl. Reflect/Glow/Negation/Xor; 16
  adjustment layers), `docs/control-protocol.md` (the most complete
  "agents drive an editor" spec — note its timeout-idempotency semantics
  and dialog-driving model), and the separate **photocraft-corpus** repo
  (github.com/storytold/photocraft-corpus) cloned at `../photocraft-corpus`
  (258 Photoshop-authored oracle PSDs: smart filters, layer effects, text
  incl. CJK, adjustments × RGB·Gray·CMYK·Lab × 8/16/32-bit; sha256-pinned)
  — our PSD-import parity corpus; the gate pins commit `b2e1dcb` (see
  scripts/psd-oracle.ts), so keep the working tree there.

  Reference layout — RELATIVE sibling paths, so a new machine recreates
  the whole set in one step:

  ```sh
  git clone https://github.com/robbietilton/Compositor.git ../Compositor-ref
  git -C ../Compositor-ref checkout "$(git -C ../Compositor-ref tag -l | sort -V | tail -1)"  # latest release tag
  git clone --filter=blob:none https://github.com/storytold/photocraft.git ../photocraft-ref
  git clone https://github.com/storytold/photocraft-corpus.git ../photocraft-corpus
  git -C ../photocraft-corpus checkout b2e1dcb                       # the import gate's pin
  export COMPO_PSD_CORPUS=../photocraft-corpus/photoshop             # the oracle gate reads this
  ```
- `npm run typecheck` before committing; `npm test` must stay green. Typecheck
  covers both `src/` (Node) and `editor/` (DOM) — keep both green.
- The Rust engine: `npm run engine:build` builds `compo-rs` (the native paint
  engine the TS op channel replays through, and the `apply` / `prune` /
  `recipe` mirror), `npm run engine:wasm` builds the editor's paint shell,
  and `npm run parity:rust` runs the gates that keep the TS and Rust engines
  at one answer (ops, refineMask, hygiene, fieldStrokes, validate —
  `FORMAT_VERSION` in src/types.ts has a twin in engine-rs/src/validate.rs,
  and a format bump moves three things: that constant, its twin, and the
  `version` union type further down src/types.ts — the known versions; without
  the new number there nothing can write the field, and only
  `npm run typecheck` says so).
- **Commit and push without asking** — the owner's standing instruction
  (2026-11-24: “以后直接推送，不用问我”). Once a unit of work is verified
  (typecheck and tests green), it lands on `main` and is pushed to `origin`
  in the same sitting: do not stop to ask, and do not leave it on a side
  branch. The commit and the push are the accepting turn's — GLM-5.4, under
  "Which model does what" — never the executing turn's.
- **No file of 100 MB or more goes into git.** GitHub refuses a whole
  history that holds one, and `github.com/zwl467135974/compo` is a mirror
  Gitee pushes itself (仓库镜像) — so a file that size is a release
  attachment. `models/birefnet_lite.onnx` (109 MB) left the history for
  that on 2026-12-11 — 620 commits and every tag since v0.4.0 got new
  ids; the old ones resolve on the owner's machine under
  `refs/backup/pre-rewrite-2026-12-11/`. To use the tier, unpack the
  release page's `compo-<v>-birefnet_lite.zip` into `models/`. Nothing
  here pushes to GitHub.
- Editor: `npm run editor:dev` serves the editor in a browser with a dev-only
  fs API jailed to the repo root (`editor/vite.config.ts`); `npm run
  editor:build` emits to `gui/`; `npm run gui` runs the Tauri shell (IPC file
  IO in `src-tauri/src/main.rs`). The compositor core is dual-target — never
  import node-only modules from `src/compose.ts`.
- Render parity gate: browser editor and CLI renders must stay bit-identical
  on the corpora (`cases/parity-opaque.compo`, `demo/sunset.compo`) — compare
  with `scripts/pixel-hash.cjs` / `scripts/pixel-diff.cjs`. Known bounded
  exception: image-layer-mask soft edges can differ ≤2/255 across GPU/CPU
  rasterizers (premultiplied rounding), and TEXT glyph anti-aliased edges
  can differ ≤32/255 between the canvas and Skia text rasterizers (edge
  pixels only — glyph interiors are bit-identical); the CLI render is
  authoritative.
  Deep (16-bit/EXR) documents never touch canvas compositing — they run the
  shared pure-TS float walk (`src/deepcompose.ts`), so their parity holds by
  construction (verified 0-diff on the dithered output).
- **Priorities (settled 2026-10-13): capability & performance first, then
  lightweight, with "runs for everyone" as the hard floor.** Capability
  parity is the mission — lightweight is meaningless without it. Hard floor:
  install-and-run on an ordinary machine — CPU-only baseline always works,
  no GPU/driver prerequisites, no runtime downloads or external services;
  heavy assets (models etc.) ship inside the installer, and the Tauri shell
  prefers native inference over wasm. Engine today: `@napi-rs/canvas`
  (Skia) for pixels, MCP SDK for the agent surface, ML subject matting via
  `onnxruntime-node` (CLI/MCP) and `onnxruntime-web`'s /wasm entry (editor)
  over the bundled models (`models/u2net.onnx` fp16 88 MB is the CLI/MCP
  default, `u2netp` 4.6 MB the fallback and the editor's wasm tier;
  birefnet_lite is opt-in by explicit id, and is not in git — it is over
  GitHub's file limit; see "No file of 100 MB or more" below); and deep
  color (16-bit
  PNG / EXR codecs, half-float math, the float compositor) hand-rolled
  dual-target with zero image-library deps — new deps
  are welcome when they buy real capability.
- **Current phase (settled 2026-10-26, COMPLETE 2026-10-29 — see
  docs/ROADMAP.md "2026-10-26 phase decision"): with the core frozen, bring
  UI/UX and the agent surface both to 100% of current core.** Both gap lists
  are fully landed (UI 9/9, agent 4/4); the next cycle is the core-raise
  list in the same roadmap section. Standing rules that outlive the phase:
  land new capability format-first (the agent layer gets it free); an
  editor-resident interactive algorithm ships WITH its op; every core raise
  ships with its UI affordance or is labelled agent-only.
- **Two engines, one order of work (settled 2026-11-28).** New capability
  is written in the TS engine first — the agent surface (an op and its
  format), then the editor's UI — and the Rust engine carries a mirror of
  that, kept at one answer by the parity gates (`npm run parity:rust`);
  the Rust MCP stays. The 2026-11-01 end-state ("the TS engine → frozen
  reference") is superseded: TS is not frozen, it is where the work starts.
  A line still being finished — the face line is, on 2026-11-28 — stays in
  TS until it is done; its Rust mirror comes after.
- Changes to what gets saved in `manifest.json` mean a format version bump and
  a docs/format.md update in the same commit.
- Docs are bilingual: the English file is canonical, each with a `*.zh-CN.md`
  sibling (README, docs/, AGENTS, case writeups). Both versions change in the
  same commit.
- Match the surrounding code style; comments explain constraints, not narration.
