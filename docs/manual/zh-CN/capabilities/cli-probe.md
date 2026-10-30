---
id: cli-probe
kind: capability
status: done
family: batch
tool: compo_probe
ui: `compo probe <dir> --at x,y --region x,y,w,h --subject --deep`
verify: compo probe <dir> --at 320,240
ps: PS 没有对应功能；这是 agent 的「眼睛」，也是本手册每条 verify 的基础。
---
# 测量：compo probe

## 什么时候用

用数字代替眼睛：颜色、覆盖率、主体包围盒、HDR 浮点值。

## 三步上手

1. 先 `compo render` 出图
2. `compo probe` 打点或量区域
3. 把期望值写成断言，进 CI

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- probe 读的是合成结果，不是单个图层
- 区域坐标是文档空间，注意画布原点

## 和 PS 的差别

PS 没有对应功能；这是 agent 的「眼睛」，也是本手册每条 verify 的基础。

## 验证

```
compo probe <dir> --at 320,240
```
