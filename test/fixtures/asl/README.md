# The .asl acceptance instrument (machine-local, private-repo transfer only)

[English](README.md) | 中文同文（双语合一）。

`Abstract Styles.asl` (2,264,336 bytes, SHA-256 to be recorded on first
parse) is **Adobe's own shipped style library**, copied from the local
Photoshop 23.0 install (`Presets/Styles/`) on 2026-11-05. It is the
acceptance instrument for the .asl reader (batch 2's tail): the reader is
validated against Photoshop's own writer output, the same standard the
.atn parser is held to (`test/fixtures/atn/`).

Rules, per the project's materials policy:

- **Adobe's proprietary content** — it lives in this PRIVATE repository as
  a machine-to-machine transfer of possession. Never redistribute it
  outside this repo, never commit derivatives that embed its bytes.
- The .asl READER must be implemented clean-room (the container + key
  layout design in the ROADMAP ledger; photocraft's `crates/psd/src/asl.rs`
  is the reference spec, same as atn.rs was for the parser).
- The implementation parses this file WITHOUT copying its bytes or its
  style content into anything that ships.
