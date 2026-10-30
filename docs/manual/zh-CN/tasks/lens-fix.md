---
id: lens-fix
kind: task
status: done
family: filters
op: applyLensProfile
ui: 滤镜 › 镜头配置库（lensfun）… → 选相机/镜头
verify: compo probe <dir> --at 320,240
ps: 同 PS 的镜头校正；差别：数据库是 lensfun，覆盖不同。
---
# 镜头畸变与暗角

## 什么时候用

广角边缘的桶形、四角暗角、紫边，一次修掉。

## 步骤

1. 选中图像层
2. 打开镜头配置库
3. 选相机与镜头
4. 勾选畸变/暗角/色差

## 常见失败

- 库里没有的镜头只能手调
- 校正后四角被拉进来，检查构图

## 和 PS 的差别

同 PS 的镜头校正；差别：数据库是 lensfun，覆盖不同。

## 验证

```
compo probe <dir> --at 320,240
```
