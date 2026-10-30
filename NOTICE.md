# Third-party data notices

## Lens profile database (`data/lensfun.json`, `src/lens-data.ts`)

Converted from the [lensfun](https://lensfun.github.io) project's XML
database files (fetched 2026-10-29). Lensfun's calibration data is
distributed under the **Creative Commons Attribution-ShareAlike 3.0
License** (CC-BY-SA-3.0). Attribution: the lensfun project and its
contributors — https://lensfun.github.io. Regenerate the bundled copy
with `scripts/update-lensfun.py`.

## Subject-matte models (`models/u2net.onnx`, `models/u2netp.onnx`)

Both are ONNX exports of [U²-Net](https://github.com/xuebinqin/U-2-Net)
(Nest and Bio Informatics, National University of Singapore), original
weights distributed by the [rembg](https://github.com/danielgatis/rembg)
project (Apache-2.0) as `u2net.onnx` / `u2netp.onnx`. `models/u2net.onnx`
is a float16 conversion of the rembg `u2net.onnx` export (onnxconverter
-common, weights unchanged). U²-Net is licensed **Apache-2.0**; attribution:
Xuebin Qin, Pramod Rao Yaganti, Kaili Yang, Long Chen, Prabir
Bhattacharya, Ming-Sing Chui, Hongyuan Zhu, and the rembg contributors.

## Subject-matte model (opt-in, not bundled)

`models/birefnet_lite.onnx` — drop-in optional tier, NOT distributed in
this repository. [BiRefNet](https://github.com/ZhengPeng7/BiRefNet) by
Zheng Peng et al. (2024), MIT license; ONNX export from
onnx-community/BiRefNet_lite-ONNX. Users who download it themselves are
bound by its license terms.
