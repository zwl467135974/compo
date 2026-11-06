# Smart-object fixtures — real bytes (acceptance instruments)

From the psd-tools repository (psd-tools/psd-tools, MIT — tests/psd_files).
Private repo only, per the materials policy.

| file | what it is | role |
|---|---|---|
| `smartobject-layer.psd` | one placed smart object ("A.png", 378-byte embedded PNG, lnk2+SoLd) | **the primary acceptance instrument** — import must stage the embedded original byte-exact (`images/<id>.original.png`) and record `smartSource` on the layer |
| `smart-object-v8.psd` | another real placement (lnk2/lnkE/liFD) | parity variety |
