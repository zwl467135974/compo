# RECORDS — T01 development recipe 显影配方 执行记录

## 2026-11-14 — materials 素材 (autonomous round, direction #4 opens)

- Direction #4 opens per the occupation map (摄影师 RAW 与批处理, priority
  100 — the first direction whose craft is TONAL, not compositional).
- Two REAL photographs registered (web index, source URLs in
  MATERIALS registration): raw-sky-clouds.webp (720×1280, deep-blue sky +
  white clouds) and raw-portrait-window.jpg (1280×1280, dim window
  portrait with autumn/snow background). Note: the sky file arrived as
  WebP mislabeled .jpg — renamed; @napi-rs/canvas decodes WebP.
- The development oracle IS the engine: `camera-raw` rides Photoshop's
  measured Camera Raw tables (763 LUTs bundled) — the industry oracle
  bundled in-engine, the acceptance anchors on measured directional deltas.

## 2026-11-14 — the recipe iteration ladder 配方迭代阶梯 (v1→v4, sky photo)

The declared intent (every version): lift the mids modestly, protect
highlights, grow the tonal spread and chroma, warm slightly, keep
texture, never clip. Measured after each version (sky, meanLum 113
bimodal: 45.6% dark + 12.3% bright):

| v | recipe changes | mid-lift | highlights | spread | chroma | warmth | verdict |
|---|---|---|---|---|---|---|---|
| 1 | exposure +0.55, contrast 18, highlights −20, shadows 25, temp 12, vibrance 14 | +? in band ✓ | **+15.4** ✗ | **−1.8** ✗ | **−9.2** ✗ | ✓ | 6/9 |
| 2 | exposure +0.3, highlights −35, contrast 30, vibrance 20 | ✓ | **+10.5** ✗ | **+7.4** ✗ | **+5.3** ✗ (near) | ✓ | 6/9 |
| 3 | exposure +0.15, highlights −40, contrast 36, shadows 20, vibrance 26 | **+5.7** ✗ (near) | **+7.6** ✗ | **+9.4** ✗ (near) | ✓ | **−6.5%** ✗ | 5/9 |
| 4 | exposure +0.25, shadows +34, temp +18 | ✓ | **+11.9** ✗ (regressed) | **+7.8** ✗ (regressed) | **−2.9** ✗ (regressed) | ✓ | 6/9 |

**The coupling is real**: exposure ↓ protected the clouds but starved the
mid-band; shadows ↑ lifted the mids but desaturated the dark-blue ground;
temperature ↑ fixed warmth but pushed exposure's clouds. **v3 reverted as
the best measured state** (5/9, every miss a near-miss: 5.7 vs 8,
7.6 vs 6, 9.4 vs 10, −6.5 vs +4).

- Also learned: the visual "high-key sky" read was WRONG — luminance-wise
  the deep-blue sky is DARK (45.6% dark px); the mean-113 flat branch was
  honest. The bimodal histogram (dark ground + bright clouds) is the
  photo's real structure.

## 2026-11-14 — the portrait at v3: the LOW-KEY finding 低调发现

- meanLum 66 (a dim indoor shot): the flat-lift recipe barely moved it
  (mid-lift +0.4, spread −1.9). A 66-mean photo needs a STRONGER lift —
  real ACR scales exposure to the histogram depth.
- **Next round's known step**: key-strength scaling — the flat branch
  scales the lift by the histogram depth (e.g. meanLum < 90 → exposure
  +1.1, shadows +40), declared per-photo in the spec with its evidence.

## The ladder 评级 (current, honest)

- Sky at v3: **5/9** — spread/chroma/texture/clipping/vibrance-asymmetry
  PASS; mid-lift/highlights/warmth near-misses (the slider coupling).
- Portrait at v3: **3/9-style partial** — the low-key lift strength
  finding is the next known step.
- T01 stays **OPEN (in progress)** — recipe tuning measured per round;
  no false closure. The task-iteration IS the corpus content.

## Standing practice reinforced

- Read the histogram before the signs (the mean hides bimodal).
- Slider coupling on bimodal photos is real — one knob per iteration,
  measured, recorded (this table is the training content).
- An instrument clause that assumes ALL photos are flat will misjudge
  high-key and low-key photos — per-key declared bands (landed this
  round).
