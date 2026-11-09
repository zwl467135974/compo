# The rich smart-object acceptance instrument (machine-local, private repo)

[中文同文（双语合一）。]

Real Photoshop-authored smart objects from the PS machine (2026-11-07,
Photoshop 23.0 via COM; generator scratch/ps-forensics/make-smart.jsx):

- `smart-probe-jpg.psd` — a placed smart object whose **embedded original
  is JPEG bytes** (the lnk2/liFD linked-file data carries FFD8 — the
  "non-PNG embedded original" case the basic psd-tools fixtures do not
  cover), over a white 400×300 base.
- `warp-source.jpg` / `warp-source.png` — the placement sources.

**Open item (the Cylinder warp)**: the AM warp descriptor keys were not
guessed correctly (the generic warp setd rejects warpValue/warpBend on
this build); the instrument completes with 4 UI clicks on the PS machine —
编辑 → 变换 → 变形 → 选 圆柱（或任意自定义网格）→ 保存 — or by recording
the descriptor with ScriptingListener. The reader work (Cylinder-warp mesh
parsing) waits for that variant.

Rules: private-repo transfer only, never redistribute; the reader is
clean-room against the public PSD spec validated BY these files.

## 2026-11-07 update — the WARP variant landed

`smart-probe-cylinder.psd` — the completed rich instrument: a smart
object (via the layer's 转换为智能对象 — NOTE: the 置入嵌入对象 path lost
the smart identity three times on this PS 23.0 build; the convert path
held) whose placed-layer descriptor carries:

- `warpStyle = warpCustom` + `warpValue/warpPerspective/warpRotate`
- **`customEnvelope` → `meshPoints` (ObAr)** — the 4×4 warp-mesh coordinate
  array the Cylinder-warp reader parses
- `bounds` (classFloatRect) + `uOrder`
- the embedded original via `lnk2/liFD`

This file is the acceptance instrument for the **Cylinder/custom-warp
mesh reader** (the shelved smart-object capability).

## 2026-11-09 correction — smart-probe-jpg.psd is FLATTENED

A re-audit of the shelf found this file carries **no smart object at
all**: byte-scan shows no `lnk2`/`liFD`/`soLD` anywhere, and ag-psd reads
two plain pixel layers (背景 + warp-source, no placedLayer). The JPEG
bytes at offset 19542 ride inside a metadata block with no linked layer —
the same **置入嵌入对象 identity loss** this PS 23.0 build is recorded for
in the cylinder entry above: the file was made through the place route
(before the convert-route discovery) and flattened on save. Its 2026-11-07
description above ("a placed smart object whose embedded original is JPEG
bytes") is stale — it described the intended content, not what survived
the save.

Consequences handled the same day:
- the "non-PNG embedded original" leg had **no valid instrument**, and the
  reader only staged PNG originals (the jpg/webp branch was a comment that
  the code never implemented) — the engine gap is closed (staging by the
  file's own mime, test/psd-import.test.ts's synthetic lnk2+SoLd JPEG
  round-trip: byte-exact, correct mime, ext kept);
- **the real-instrument leg reopens**: one forensic click on the PS
  machine — place a JPEG, then 转换为智能对象 (the convert route, NOT the
  place route) — saves a file with a live JPEG-linked smart object. Not
  blocking any shipped capability; the synthetic round-trip carries the
  acceptance until that file exists.
