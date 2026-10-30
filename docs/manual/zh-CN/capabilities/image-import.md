---
id: image-import
kind: capability
status: done
family: files
ops: importImage, replaceImage
ui: 文件 › 导入图像…（PNG/JPEG/WebP/GIF/BMP/SVG/RAW/HEIF）；替换用右键「替换图像」
verify: compo validate <dir>
ps: 同 PS 的「置入」和「替换内容」；差别：替换是像素级，不做智能对象那样的非破坏缩放。
---
# 导入图片与替换像素

## 什么时候用

把外部图片放进工程；或换掉某一层的像素但保留它的 id、蒙版和效果。

## 三步上手

1. 导入图像… 选文件，作为新层落进来
2. 要换像素：右键图层 → 替换图像
3. 检查蒙版是否还对齐

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 导入会把图片复制进工程，不引用原路径
- 替换不同尺寸的图会让蒙版和效果错位

## 和 PS 的差别

同 PS 的「置入」和「替换内容」；差别：替换是像素级，不做智能对象那样的非破坏缩放。

## 验证

```
compo validate <dir>
```
