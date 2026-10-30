---
id: export-psd
kind: capability
status: done
family: files
tool: compo_export_psd
ui: 文件 › 导出… → 格式选「PSD（分层交付）」；agent 用 `compo export-psd`
verify: compo export-psd <dir> -o /tmp/manual-export.psd
ps: 同 PS 的「存储为 PSD」；差别：文字和调整层不保留可编辑性，只保留像素结果。
---
# 导出 PSD

## 什么时候用

把工程交回 Photoshop 或给下游：保留图层、组、蒙版、混合模式。

## 三步上手

1. 文件 › 导出… → PSD
2. 选路径导出
3. 在 PS 里打开，检查组和蒙版

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 文字层会栅格化，PS 里不能再改字
- 调整层导出为像素层，参数不可回改

## 和 PS 的差别

同 PS 的「存储为 PSD」；差别：文字和调整层不保留可编辑性，只保留像素结果。

## 验证

```
compo export-psd <dir> -o /tmp/manual-export.psd
```
