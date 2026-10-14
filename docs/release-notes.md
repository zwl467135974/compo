# Release notes

## v0.1.0 (2026-10-14) — first desktop release

The first build handed to working artists. What's inside:

- **Engine**: layered compositor with 20 adjustment kinds (live, re-editable,
  maskable), Photoshop-consistent blend modes, deep color (16-bit PNG / EXR /
  Radiance HDR documents), ML subject select (bundled u2netp — no downloads),
  content-aware fill, three-mode spot healing, clone/heal stamps, blur/smudge/
  liquify brushes, selections with feather/expand/contract/color-range.
- **Print**: full CMYK pipeline on CPU — soft proof (校样颜色 / 溢色警告)
  with installed ICC profiles, ink probe, CMYK TIFF / Adobe CMYK JPEG /
  print PDF export.
- **UI**: Photoshop muscle memory — five-region layout, menu bar, right-click
  menus, the PS keymap (remappable in 设置 › 快捷键), digit-key opacity,
  marquee constrain/center, Tab/F screen modes, eyedropper/hand/zoom/crop
  tools. Everything runs CPU-only; GPU brush acceleration exists but is
  **off by default** (设置 › 性能, experimental).
- **Agent-native**: the same document folder is scriptable end to end —
  `compo` CLI + MCP server, atomic ops, exact pixel probing.

Known gaps to set expectations: no History panel (Ctrl+Z / Ctrl+Shift+Z
step undo/redo), no panel docking, no crop presets, text/shape layers are
simpler than PS's. Documents are **folders** (`manifest.json` + `images/`) —
save-as picks a new folder.

| artifact | platform |
|---|---|
| `compo_0.1.0_x64_en-US.msi` / `.exe` (NSIS) | Windows 10+ x64, no prerequisites |
