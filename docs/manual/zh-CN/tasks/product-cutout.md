---
id: product-cutout
kind: task
status: done
family: selection-mask
tool: compo_cut_subject
ui: 选择 › 选择主体 → 选区 → 图层蒙版 → 导出 PNG
verify: compo probe <dir> --subject --region 0,0,120,120
ps: PS 走「选择主体 → 选择并遮住 → 输出蒙版」；我们少一步，但没有实时边缘预览。
---
# 产品白底抠图

## 什么时候用

电商主图：产品从任意背景里分出来，放到纯白或新背景上。

## 步骤

1. 选中产品层，选择主体
2. 选区 → 图层蒙版
3. 蒙版上收 1px 去掉背景反光
4. 置入白底，导出 PNG

## 常见失败

- 边缘有一圈背景色：蒙版收 1px 或 cleanMatte
- 透明产品（玻璃）不要用这个方法，走钢笔

## 和 PS 的差别

PS 走「选择主体 → 选择并遮住 → 输出蒙版」；我们少一步，但没有实时边缘预览。

## 验证

```
compo probe <dir> --subject --region 0,0,120,120
```
