---
id: new-open-save
kind: capability
status: done
family: files
ui: 文件 › 新建… / 打开… / 保存 / 另存为…；启动页也有「新建/打开项目」
verify: compo validate <dir>
ps: 同 PS 的文档模型，但保存单位是工程文件夹；PSD 是单个文件。
---
# 新建、打开、保存

## 什么时候用

工程的日常入口。工程是一个文件夹：manifest.json + images/。

## 三步上手

1. 新建：设画布尺寸
2. 打开：选工程文件夹（不是单张图）
3. 保存：写回 manifest 与改动过的图片

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 工程文件夹可以整个拷贝/压缩，路径不外引
- 另存为会复制图片资产，工程变大

## 和 PS 的差别

同 PS 的文档模型，但保存单位是工程文件夹；PSD 是单个文件。

## 验证

```
compo validate <dir>
```
