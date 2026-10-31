# T01 — cutout → white-background listing image 抠图换白底

Task card #1 of [ecommerce-listing](../README.md). Status: **card + instrument
landed 2026-10-31; first real run pending** (execution is the last step —
card first, then runs).

## Task 任务

Given one raw product photo, produce the platform-compliant white-background
deliverable (淘宝/天猫 白底图).

输入一张原始产品照,产出合规的白底图交付物(淘宝/天猫白底图)。

- **Input 输入:** one file from [../materials/raw/](../materials/raw/) —
  start the T1 ladder (uniform background), then T2, then T3
- **Deliverable 交付物:** `<material-stem>.jpg`, 800×800 JPEG
- **Per run 每次执行:** one material → one deliverable → one record

## Acceptance 验收

**Instrument (measurable) — `../accept/white-bg.mjs`, thresholds on the card:**

| # | clause 阈值 | value 值 |
|---|---|---|
| 1 | format + size | JPEG, exactly 800×800 |
| 2 | edge-touch 贴边 | bbox touches L&R **or** T&B within 2px |
| 3 | occupancy 占比 | the non-touched axis ≥ 50% (anti-speck); the touched axis is full by clause 2 — the official spec fills the LONG axis for non-square products (run #5: a wide shoe cannot reach 70% height) |
| 4 | background purity 背景纯白 | outside bbox(+4px): every channel ≥ 245 (JPEG-honest; was 248 — run #4 attribution: a single 246px of JPEG ringing tripped it; real ghosts sit 200–240) |
| 5 | edge ring 边缘 | 4px band around bbox: ≥ 240 |
| 6 | background removed | content must not touch all 4 edges |
| 7 | single component 单连通体 | disconnected part ≥1280px = shadow/debris → fail; product sets pass `--multi-ok` (union bbox still obeys 2–3) |
| 8 | bg-clue 背景指纹 | `--bg r,g,b --bg-tol N --bg-max 2%`: ≤2% of canvas within the material's bg color, near-white (≥248) excluded — catches raw photos whose bg travels INSIDE the content bbox (run #2 false pass). Undecidable when the product wears the bg's color family (watch band ≡ gray; display set: cream products ≡ warm surface, run #6) → pass `--bg-max 1`, matte provenance + visual review decide |

Instrument calibration provenance: [../accept/CALIBRATION.md](../accept/CALIBRATION.md)
(6 fixtures, 2026-10-31; lesson: dark disconnected shadows read as content —
clause 7 exists for them; attached shadows stay with the human clauses).
Clause 8 added after run #2's false pass; clause 4 retuned after run #4.

## Ladder results (2026-10-31, full 7) 素材阶梯战报

| material | tier | verdict | attribution |
|---|---|---|---|
| headphones-yellow-bg | T1 | PASS | hole-cleanup skill tool born; 2 software defects fixed same day |
| watch-gray-bg | T1→HARD | FAIL (attributed) | ML speck on low contrast; band ≡ bg; pen-tool territory |
| perfume-pink-bg | T1 | PASS | control case — driver lands first try |
| sneaker-red-bg | T1 | PASS | 1px JPEG noise → floor 248→245; perforation cleanup validated |
| sneaker-soft-bg | T2 | PASS (instrument) / FAIL (human: props shipped) | 2 instrument fixes (bg-clue white exclusion; occupancy anti-speck floor); product/props decision added to flow |
| sneaker-urban-bg | T3 | FAIL (attributed) | u2net chose PAVEMENT — wrong subject in a cluttered scene; gap: promptable matting |
| display-multi-object | T3 | PASS (bg-clue exemption) | multi-object set shape works; color-identity undecidability exercised |

Score: 4 PASS / 3 attributed FAIL across the full ladder — every failure
carries a named cause, a fix, or a filed gap. Runs: [runs/](runs/) — each
with deliverable.jpg + verdict.json + RECORD.md.

Tolerances (248/240) exist because JPEG is lossy — pure 255 is unreachable.
If a real run trips them wrongly, that is an **attribution event**: tune the
instrument or fix the software, and record which.

**Human review (not measurable) 人工条款(不可测):** no watermark/logo/text;
product front-facing; apparel shows no mannequin/hanger; not over-edited
(official: 保持真实性). The record marks these `pass/fail + one-line reason`.

**Engine-side cross-check 引擎侧互证(每逢执行必跑):**
`compo probe <run> --subject` — `subject.coverage` in 0.1–0.9,
`touchesEdge` consistent with clause 2 (see skills/cut-subject.md traps).

## Run flow (suggested, agent may deviate if the deliverable passes)
执行流程(建议式,交付物过验即可偏离)

1. `cp ../materials/raw/<m>.jpg <run>/input/` — the path jail rejects imports
   from outside the project, so the material must live inside first
2. `compo new <run> --width 800 --height 800`
3. `compo apply <run> -` with `addLayer { imageSource: "input/<m>.jpg" }`
4. `compo cut-subject <run>` — ML matte → mask (u2net default; per-material
   model choice is the agent's call, recorded)
5. fit to spec: scale/position so clause 2–3 hold — `compo probe --subject`
   is the ruler (mind the cut-subject traps: edge-touch clipping, grey
   fringe → feather)
6. pure-white base below the subject layer
7. `compo render <run> -o deliverable.jpg` — RGB JPEG direct from the CLI
   (alpha flattens over white, `--quality` carries; shipped 2026-10-31 —
   **corpus defect #1 fixed** by the run-#1 attribution. The old
   flatten+convert out-of-band step is gone.)
8. `node ../../accept/white-bg.mjs <run>/deliverable.jpg > verdict.json`
9. write `runs/<date>-<material>.md` from
   [runs/RECORD-template.md](runs/RECORD-template.md)

## Materials ladder 素材阶梯

| tier | materials | expected difficulty |
|---|---|---|
| T1 | watch-gray-bg, headphones-yellow-bg, sneaker-red-bg, perfume-pink-bg | uniform bg — the mechanics run |
| T2 | sneaker-soft-bg | soft gradient — mask edge quality |
| T3 | sneaker-urban-bg, display-multi-object | complex scene — ML matting + manual repair |

A card run set is "done" when all 7 pass the instrument + human clauses, or
each failure carries an attribution. Results feed the occupation-map row and
the skills.

## Attribution 归因

Every failed clause gets exactly one verdict in the record: **software
defect** (→ fix in src/, link the commit) or **skill defect** (→ update
skills/*.md or this card, link the diff). No third excuse. 没有第三个借口。
