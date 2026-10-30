# compo manual — one source, three projections

The product does not imitate Photoshop, so Photoshop knowledge cannot be the
onboarding path. This directory is the product's own language: what each
capability is, when to reach for it, how it differs from PS, and how to check
that it worked.

It is also the agent's skill corpus. A page is written once and read three
ways:

| Projection | Reader | Produced by |
|---|---|---|
| Manual page | a person | this file, read as-is |
| In-app help | a user inside the editor | `editor/src/help.ts` — bundles these Markdown files, 帮助 › 操作手册 (F1) |
| Agent skill | an agent | `npm run manual:build` → `skills/<id>.md` + `skills/index.json` |
| PS translation index | a PS user migrating over | the `ps:` field of every page, collected by the same build |

Nothing is written twice. The only hand-written artifact is the Markdown page.

## Directory

```
docs/manual/
  README.md            this file (conventions, gates, how to finish)
  en/                  English pages (canonical)
    concepts.md
    capabilities/<id>.md
    tasks/<id>.md
  zh-CN/               Chinese pages (the UI language)
    concepts.md
    capabilities/<id>.md
    tasks/<id>.md
  assets/              screenshots, before/after pairs (shared by both languages)
skills/                generated — never edit by hand
```

## Page anatomy

A capability page has exactly eight sections, in this order. The build script
extracts five of them mechanically; the prose is yours.

```md
---
id: cut-subject
kind: capability          # concept | capability | task
status: done              # stub | draft | done
op: cut_subject           # OR tool: compo_cut_subject
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选择 › 选区 → 图层蒙版
verify: compo probe --subject <layerId>
ps: 选择主体 / 选择并遮住
---
# 智能抠图

One sentence: what it produces, and what it does NOT do.

## 什么时候用
## 三步上手
## 参数怎么选
## 常见坑
## 和 PS 的差别
## 验证
```

`op` and `tool` are alternatives: a capability reachable through the ops
surface names its op; one that exists only as an MCP tool or only in the
editor names that. `manual:check` fails when the named op/tool does not
exist in the source, so a renamed op cannot leave a stale page behind.

## Writing rules

1. **Task-first, not feature-first.** The heading answers "when do I reach
   for this", not "what is this". PS tutorials are feature-first; that is
   why they are unsearchable when you actually have a job to do.
2. **Every page ends with a check.** `## 验证` carries a command whose output
   can be asserted (usually `compo probe`). A tutorial that cannot be
   verified is a blog post.
3. **Screenshots come from the harness, not from a human's screen.**
   `npm run tasks:ui` drives the real UI and writes to `scratch/ui-tasks/`;
   copy the relevant frame into `docs/manual/assets/`. Docs follow the
   product, not someone's memory of it.
4. **PS appears only as a difference.** Never restate a PS feature we do not
   have. If we lack it, it belongs in `docs/ROADMAP.md`, not here.
5. **Name the cost.** Every capability has a trade-off (slower, destructive,
   needs a model, loses precision). Say it in the page; it is the part
   users trust.

## Coverage and gates

```
npm run manual:check      # frontmatter valid + every op/tool exists + skills up to date
npm run manual:build      # regenerate skills/ + ps-index.md from the pages
npm run manual:coverage   # which ops/tools still have no page
npm run manual:ui         # every 「label」 in ui:/steps exists in the editor source
npm run manual:verify     # run every page's verify: against a fixture project
```

`manual:check` is the gate that keeps this from rotting. It fails on:

- a page whose `op`/`tool` is not in `src/ops.ts` / `src/mcp.ts`
- a page missing `id`, `kind`, `status`, `ui`, or `verify`
- a `status: done` page whose `verify` command is empty
- `skills/` out of date with the pages

`manual:verify` closes the loop the prose cannot: every `status: done` page's
command is executed against `demo/sunset.compo` (override with
`--fixture`). Probe output is parsed, not just trusted: a point or region
outside the canvas, a missing coverage value, or a `validate` that does not
report OK fails the page.

A page may also declare `scenario:` — an ops batch under
`docs/manual/scenarios/` applied to a copy of the fixture before the command
runs — and `expect:` — `point[i].r>200;point[i].a==0` style assertions over the
probe JSON. Five pages use scenarios today (mask region, path mask, brush
stroke, layer ops); the rest share plain probes. A scenario is what turns
"the command runs" into "the capability did what the page claims".

`manual:ui` is the other half of the per-page check: every 「label」 in a page's
`ui:` path and steps must appear verbatim in the editor source
(`editor/index.html` + `editor/src/*.ts`). An invented menu item is caught
here, not by a reader months later.

## How to finish — 9 families, 68 pages, 24 recipes

The work is finite. Every capability page belongs to one family; each family
shares a template, a screenshot set, and a reviewer.

| # | Family | Pages | Recipes | Source of truth |
|---|---|---|---|---|
| 0 | Basics (navigation, document, colour) | 8 | 0 | `index.html` toolbar, `main.ts` menus, `navigator.ts` |
| 1 | Selection & masks | 8 | 3 | `selection.ts`, `smart.ts`, `ml-subject.ts`, `setMask`/`cleanMatte` |
| 2 | Layers, groups, blend | 8 | 3 | `document.ts`, `layers-panel.ts`, 24 blend modes |
| 3 | Tone & color | 8 | 3 | `adjustments.ts`, 27 adjustment kinds, `camera-raw.ts` |
| 4 | Retouch & repair | 7 | 3 | `clone.ts`, `heal.ts`, `patchfill.ts`, `cleanMatte` |
| 5 | Draw, type, shape | 9 | 3 | `tools2d.ts`, `text-tool.ts`, `text-warp.ts`, `shape.ts` |
| 6 | Filters & effects | 8 | 3 | `effects.ts`, `pblur.ts`, `lens-effects.ts`, `distort.ts` |
| 7 | Files, import, export | 6 | 3 | `psd.ts`, `psb.ts`, `pdf.ts`, `gif.ts`, `rawheif.ts`, `psd-write.ts` |
| 8 | Batch & agent | 6 | 3 | `ops.ts`, `cli.ts`, `mcp.ts`, `batch` |
| | **total** | **74** | **24** | |

A family batch is done when: every page is `status: done`, every page's
`verify` runs green against a real project, `manual:coverage` reports zero
missing for that family, and both language siblings exist.

Order matters: 0 first (it is onboarding), then 1 → 2 → 3 (they are the three things every job needs),
then 4 → 5 → 6 (craft), then 7 → 8 (plumbing, mostly mechanical).

## Current state

Complete: 74/74 capability pages, 24/24 recipes, both languages (196 page
files), 100 generated skill files, the PS index, and the in-app help panel
(帮助 › 操作手册, F1). `manual:coverage` reports 22/22 ops and 8/8 MCP tools;
`manual:ui` finds every quoted UI label in the editor source; `manual:verify`
runs 98/98 pages green (27 unique runs) with parsed-output assertions, five of
them exercising a scenario instead of only probing the fixture.
