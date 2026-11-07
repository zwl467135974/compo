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
