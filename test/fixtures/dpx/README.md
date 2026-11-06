# DPX / Cineon fixtures — real bytes (acceptance instruments)

From the OpenImageIO-images repository (AcademySoftwareFoundation/OpenImageIO-images,
BSD-3-Clause; original scans written by Nuke — see the creator fields). Private repo
only, per the materials policy: third-party fixtures stay out of public surfaces.

| file | what it is | role |
|---|---|---|
| `dpx_nuke_10bits_rgb.dpx` | 512×512, 10-bit log packed RGB, 4-byte words | **the primary acceptance instrument** — the reader's container walk must reproduce its 10-bit codes exactly (`ground-truth-10bit-codes.npy`, extracted through FFmpeg 7) |
| `dpx_nuke_16bits_rgba.dpx` | 512×512, RLE-compressed (size ≠ uncompressed framing) | must be **rejected loudly** (RLE unsupported, like EXR's tiled/deep rejects) |
| `checker.cin` | old Cineon container — even FFmpeg rejects it | must be **rejected loudly** |
| `ground-truth-10bit-codes.npy` | (512, 512, 3) u16 LE, raw 10-bit codes (≤1023) via FFmpeg/PyAV `rgb48le >> 6` | the pixel truth the reader is compared against |

The log→linear conversion the reader applies (printing density, the industry
standard) is arithmetic — code 685 → 1.0, code 95 → ≈0.0108, slope 1/300 per
code — documented in src/dpx.ts.
