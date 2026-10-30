---
id: print-cmyk
kind: task
status: done
family: tone-color
ui: 文件 › 导出… → CMYK TIFF / CMYK PDF，选 ICC 配置文件
verify: compo render <dir> --cmyk -o /tmp/manual-cmyk.tif
ps: 同 PS 的「转换为配置文件」；差别：导出时转换，工程本身仍是 RGB。
---
# 印刷交付（CMYK）

## 什么时候用

交给印刷厂前把 RGB 转成 CMYK，并做软打样检查。

## 步骤

1. 先做软打样看色域警告
2. 文件 › 导出… 选 CMYK TIFF
3. 选对输出配置文件
4. 检查黑色是不是四色黑

## 常见失败

- 配置文件选错，颜色整体偏
- 纯黑文字在 CMYK 里会变四色黑，套印会糊

## 和 PS 的差别

同 PS 的「转换为配置文件」；差别：导出时转换，工程本身仍是 RGB。

## 验证

```
compo render <dir> --cmyk -o /tmp/manual-cmyk.tif
```
