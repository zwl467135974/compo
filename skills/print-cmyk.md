---
name: print-cmyk
description: Convert RGB to CMYK before handing off to a printer, and soft-proof first.
---

# Print delivery (CMYK)

**UI:** 文件 › 导出… → CMYK TIFF / CMYK PDF，选 ICC 配置文件
**Photoshop:** Same as Photoshop’s Convert to Profile; the difference: conversion happens on export and the project stays RGB.

## When
Convert RGB to CMYK before handing off to a printer, and soft-proof first.

## Steps
1. Soft-proof and check the gamut warning
2. File › Export… and pick CMYK TIFF
3. Choose the right output profile
4. Check whether blacks came out as four-colour black

## Traps
- The wrong profile shifts everything
- Pure black text becomes four-colour black and blurs on press

## Verify
```
compo render <dir> --cmyk -o /tmp/manual-cmyk.tif
```
