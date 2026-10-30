---
id: command-palette
kind: capability
status: done
family: basics
ui: 设置 › 命令面板 (Ctrl+Shift+P)；输入关键字过滤所有动作
verify: compo validate <dir>
ps: 同 PS 的快速搜索（Shift+Shift / 帮助 › 搜索）；差别：只搜命令，不搜图层名。
---
# 命令面板

## 什么时候用

键盘党专用：不用翻菜单，输几个字就能唤出任意命令、跳转图层、切换工具。

## 三步上手

1. Ctrl+Shift+P 打开面板
2. 输入「翻转」或「导出」过滤
3. 上下键选，回车执行

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 面板只列动作，不创建命令
- 关掉面板按 Esc；它不记上次输入

## 和 PS 的差别

同 PS 的快速搜索（Shift+Shift / 帮助 › 搜索）；差别：只搜命令，不搜图层名。

## 验证

```
compo validate <dir>
```
