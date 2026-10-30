---
id: qa-loop
kind: task
status: done
family: batch
tool: compo_probe
ui: `compo render` → `compo probe` → `compo apply` → 再 probe
verify: compo probe <dir> --at 320,240
ps: PS 没有可编程验收；差别：这是 agent 能独立交付的前提。
---
# 渲染—探针—修正闭环

## 什么时候用

让 agent 自己验收：每改一次都用数字确认，而不是“看起来对了”。

## 步骤

1. 定 3–5 个稳定探针点
2. 渲染后 probe，记下数值
3. 按偏差 apply 修正
4. 再 probe，直到落在容差内

## 常见失败

- 探针点跟着画布尺寸变，换尺寸要重定
- 容差太紧会永远不收敛，先定 ±2/255

## 和 PS 的差别

PS 没有可编程验收；差别：这是 agent 能独立交付的前提。

## 验证

```
compo probe <dir> --at 320,240
```
