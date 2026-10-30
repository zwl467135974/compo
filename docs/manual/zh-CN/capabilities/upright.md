---
id: upright
kind: capability
status: done
family: filters
ui: 滤镜 › 自动 Upright（检测透视，预填几何滑杆）…
verify: compo probe <dir> --at 320,240
ps: 同 PS 的 Upright；差别：只有一种检测模式，没有「水平/垂直/完全」。
---
# 自动 Upright

## 什么时候用

不想手调透视时的起点：自动检测消失点，把滑杆预填好。

## 三步上手

1. 选中图像层
2. 滤镜 › 自动 Upright
3. 在预填结果上微调，再确认

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 检测失败时会给出离谱的透视，直接撤销
- 它不是自动完成，只是省掉第一步

## 和 PS 的差别

同 PS 的 Upright；差别：只有一种检测模式，没有「水平/垂直/完全」。

## 验证

```
compo probe <dir> --at 320,240
```
