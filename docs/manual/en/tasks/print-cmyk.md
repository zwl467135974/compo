---
id: print-cmyk
kind: task
status: done
family: tone-color
ui: 文件 › 导出… → CMYK TIFF / CMYK PDF，选 ICC 配置文件
verify: compo render <dir> --cmyk -o /tmp/manual-cmyk.tif
ps: Same as Photoshop’s Convert to Profile; the difference: conversion happens on export and the project stays RGB.
---
# Print delivery (CMYK)

## When to use it

Convert RGB to CMYK before handing off to a printer, and soft-proof first.

## Steps

1. Soft-proof and check the gamut warning
2. File › Export… and pick CMYK TIFF
3. Choose the right output profile
4. Check whether blacks came out as four-colour black

## Common failures

- The wrong profile shifts everything
- Pure black text becomes four-colour black and blurs on press

## Difference from Photoshop

Same as Photoshop’s Convert to Profile; the difference: conversion happens on export and the project stays RGB.

## Verify

```
compo render <dir> --cmyk -o /tmp/manual-cmyk.tif
```
