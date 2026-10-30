---
id: lens-profile
kind: capability
status: done
family: filters
op: applyLensProfile
ui: 滤镜 › 镜头配置库（lensfun）…，选相机/镜头后应用
verify: compo probe <dir> --at 320,240
ps: 同 PS 的镜头校正；差别：走 lensfun 数据库，覆盖面和 PS 的 Adobe 库不同。
---
# 镜头校正（lensfun）

## 什么时候用

修桶形/枕形畸变、暗角、色差。用真实镜头数据库，不是手调。

## 三步上手

1. 选中图像层
2. 滤镜 › 镜头配置库
3. 选相机与镜头，勾选要修的项

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 裁切会吃掉边缘，校正后检查画布
- 手机镜头常常不在库里，只能手调

## 和 PS 的差别

同 PS 的镜头校正；差别：走 lensfun 数据库，覆盖面和 PS 的 Adobe 库不同。

## 验证

```
compo probe <dir> --at 320,240
```
