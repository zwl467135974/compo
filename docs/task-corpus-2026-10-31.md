# The task-corpus campaign — origin note (2026-10-31)

[English](task-corpus-2026-10-31.md) | [中文](task-corpus-2026-10-31.zh-CN.md)

Settled with the project owner in a brainstorm on this date. Recorded here
because the **reasoning is the asset**: this program must stay traceable to
its origin so work can resume seamlessly on any machine.

## The owner's thesis (condensed, as stated)

The current manual and skills teach the product's own language — 95 skill
files explaining what compo can do. What's missing is the layer users
actually arrive from: **their work**. Map who uses Photoshop by profession
and position first — "programmer" is one profession but many positions
(algorithm, frontend, backend, ops), and one position splits again by
domain (IoT, games, e-commerce) with different stacks and business needs.
The same holds for Photoshop users. Only after that mapping: per direction,
which PS features they use, what the tasks are, what raw materials they
start from, what deliverables they hand over. Design our work tasks from
those, then train against them for real. A task that cannot be completed is
either a **software defect** (fix the software) or a **skill defect** (train
the skill) — no third excuse. The skills that settle out are dual-use: the
agent's runtime ability and the best human curriculum for learning compo.
That accumulated case corpus — not the code, which anyone can
reverse-engineer — is what makes compo *surpass* Photoshop instead of
cloning it.

## Why this is the right next move (agreed analysis)

1. **Work-first vs product-first.** The existing skills already contain
   task-shaped seeds (`portrait-swap-bg`, `product-cutout`, `sprite-sheet`),
   but they are fake tasks reverse-derived from features. Real tasks are
   forward-derived from occupations and carry authentic materials and
   acceptance standards. This program replaces the fake foundation with a
   real one; the manual (product language) and this corpus (work language)
   become complementary layers.
2. **agent-regression grows up.** `scripts/agent-regression.ts` becomes the
   runner for corpus tasks: occupational regression — real work as the
   external test set, so capability is measured against someone else's
   definition of done, not our own.
3. **The moat is three things code does not carry:** (a) the task corpus +
   materials library (authentic input→deliverable pairs), (b) the
   capability-evolution record (which defect was forced by which task of
   which occupation — a product-decision database), (c) the agent skill
   library (execution traces). Code is the carrier, not the moat.

## The chain (canonical form)

profession → position → direction → **task card** (task, materials,
deliverable, acceptance instrument, PS-feature set) → run (agent and human)
→ **attribution** (software defect | skill defect) → fix / train → skill +
case crystallized.

## Methodology settled at origin

- **Tutorial mining.** Every Photoshop tutorial is a complete task record:
  occupation clue, task description, materials (often downloadable), steps,
  deliverable. The web's tutorial corpus is the largest free task mine.
  Self-made materials double as capability tests (compo generating its own
  fixtures).
- **Verifiability is the open problem.** Pixel metrics (`compo probe`)
  cover metric-verifiable deliverables (cutout precision, color specs);
  aesthetic deliverables (skin retouch naturalness, poster quality) need
  proxies (e.g. texture-preservation metrics), blind A/B against the
  original deliverable, or graded scoring. Unsolved acceptance = stalled
  training loop; this must be settled during Phases 0–1.
- **Sampling bias guard.** The English tutorial ecosystem skews
  photography / concept art; the largest user blocks (e-commerce design,
  new-media operations) live in Chinese-language sources. Both are mined
  deliberately.
- **Dual-reader skills.** Everything this program crystallizes is written
  task-first, readable as agent skill and as human lesson in one pass.

## Phases

- **Phase 0 — occupation map v1.** Three layers (profession → position →
  direction), one-line job description, user-scale estimate, task
  frequency, compo-coverage first cut per direction. This is the index for
  all later research; bilingual, in repo.
  **Landed 2026-10-31:** [docs/occupation-map.md](occupation-map.md) —
  34 directions scored, three pilots recommended.
- **Phase 1 — pilot the full loop** on 2–3 directions. Standing
  recommendation: **e-commerce design + portrait retouching** (largest user
  blocks, most structured tasks, best match to current capability). The
  owner's choice overrides; the map's ranking exists to inform that choice.
- **Phase 2 — map-wide rollout.** Priority = user scale × task frequency ×
  capability match.
- **Phase 3 — standing flywheel.** Every core raise lands with task cards;
  every failed run files a defect or updates a skill.

## Standing rules that outlive the campaign

- A task card lands **with materials and an acceptance instrument**, or it
  does not land.
- Every failed run gets a recorded attribution (software vs skill).
- Skills from this program are task-first, dual-reader.
- Corpus entries are dated, reproducible, bilingual — like the rest of
  docs/.

## Relation to existing assets

- `manual/` + `skills/` — the product language; this corpus is the work
  language; the two cross-reference.
- `scripts/agent-regression.ts` — becomes the corpus task runner.
- photocraft-corpus (258 oracle PSDs) — the import-parity cousin:
  authored-by-Photoshop truth. This program is its active sibling:
  authored-by-work truth.

## Open questions (Phase 0 answers or schedules these)

- Acceptance instruments for aesthetic deliverables — which proxies, which
  grading scale, who grades.
- Corpus storage layout (per-direction directories with materials + compo
  manifest fixtures? under `cases/` or a new `corpus/`?).
- Licensing labels per material source (CC0 / self-made / tutorial-derived).
- The definition of "done" per task card — per-card thresholds, recorded on
  the card.


## 2026-11-09 — the corpus-method correction (owner)

The phase-machine flywheel is **retired as a method**: the ten-card
breadth run (10/10 PASS after the fix phase) proved the agent surface,
but the owner judged the shape insufficiently rigorous — breadth over
depth. The standing corpus method is the **direction deep-study route**
direction #2 opened: per direction, the deep-study doc first (task
inventory → spec digest → materials plan), then cards with
declared-spec acceptance instruments, one direction at a time, to
completion. Corpus directions are a separate track from engine
implementation. The run's artifacts (cards, skills/, defects.md, the
final report) stand as the record of what that pass produced.
