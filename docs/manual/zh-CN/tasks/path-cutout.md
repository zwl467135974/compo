---
id: path-cutout
kind: task
status: done
family: draw-type
op: pathToMask
ui: 钢笔 (P) 逐点勾轮廓 → 闭合 → 路径转蒙版
verify: compo probe <dir> --subject --region 0,0,120,120
ps: 同 PS 的钢笔抠图；差别：没有「转换点工具」，锚点类型在路径选择里改。
---
# 钢笔抠产品

## 什么时候用

硬边产品（盒子、瓶子、硬件）用钢笔比智能抠图更准。

## 步骤

1. 放大到 200%，沿轮廓落点
2. 弧线用少点 + 手柄
3. 闭合路径
4. 路径转蒙版，检查边缘

## 常见失败

- 点太密边缘会发硬，弧线尤其明显
- 开放路径不能转蒙版

## 和 PS 的差别

同 PS 的钢笔抠图；差别：没有「转换点工具」，锚点类型在路径选择里改。

## 验证

```
compo probe <dir> --subject --region 0,0,120,120
```
