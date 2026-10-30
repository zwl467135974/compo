---
id: export
kind: capability
status: done
family: files
tool: compo_render
ui: 文件 › 导出…，选格式（PNG/JPEG/PDF/GIF/PSD/CMYK/16-bit/EXR/HDR）
verify: compo render <dir> -o /tmp/manual-export.png
ps: 同 PS 的「导出为/存储为」；差别：格式选项是显式列表，没有「导出为」的实时预览。
---
# 导出图片

## 什么时候用

交付成品：网页图、印刷件、动画、HDR、分层 PSD。

## 三步上手

1. 文件 › 导出…
2. 选格式与质量/缩放/DPI
3. 确认导出，文件落在工程目录或你选的位置

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- CMYK 需要先装 ICC 配置文件，否则列表是空的
- 16-bit/EXR/HDR 只对 deep 文档出现

## 和 PS 的差别

同 PS 的「导出为/存储为」；差别：格式选项是显式列表，没有「导出为」的实时预览。

## 验证

```
compo render <dir> -o /tmp/manual-export.png
```
