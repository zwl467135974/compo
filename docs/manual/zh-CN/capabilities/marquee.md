---
id: marquee
kind: capability
status: done
family: selection-mask
ui: 工具栏「矩形选框」拖动；Shift+M 切椭圆；Shift 加选 / Alt 减选
verify: compo probe <dir> --region 100,100,200,200
ps: 同 PS 的矩形/椭圆选框；差别：羽化是事后命令，不是工具选项。
---
# 选框与椭圆选框

## 什么时候用

需要一块规则区域时：整块调色、局部模糊、裁掉一块。

## 三步上手

1. 拖出选区
2. Shift 加选 / Alt 减选
3. 要正方形或正圆时按住 Shift 拖

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 羽化是事后命令：建完选区再 选择 › 羽化…
- 选区不跟随图层移动，移动图层前先取消选择

## 和 PS 的差别

同 PS 的矩形/椭圆选框；差别：羽化是事后命令，不是工具选项。

## 验证

```
compo probe <dir> --region 100,100,200,200
```
