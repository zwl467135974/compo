# The spot-channel acceptance instrument (machine-local, private-repo transfer only)

[中文同文（双语合一）。]

Two real Photoshop-authored files carrying **two spot channels** each,
generated on the PS machine (2026-11-07, Photoshop 23.0 via COM; generator
in scratch/ps-forensics/make-spot.jsx + make-tiff.jsx):

- `spot-probe.psd` — 200×300 RGB, **5 channels = RGB + 2 spot**
  ("SPOT GREEN" 100% solidity, "SPOT AMBER" 60% solidity), over a two-color
  base. Each spot channel carries paint structure: a 50%-density block, a
  full-density block, and a 60%-solidity band.
- `spot-probe.tiff` — the same document as TIFF:
  **SamplesPerPixel 5, ExtraSamples×2** (the TIFF extra-samples contract
  the reader must honor).

These are the acceptance instrument for the **spot channel reader**
(shelved capability: PSD/TIFF extra samples). Rules, per the materials
policy: Adobe-adjacent content in this PRIVATE repository as a
machine-to-machine transfer — never redistribute outside this repo. The
reader is implemented clean-room against the public PSD/TIFF specs
validated BY these files: PSD = the extra channel records in the layer
section + the channel-count extension; TIFF = ExtraSamples (338) with the
spot semantics.
