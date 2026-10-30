---
id: opid-idempotency
kind: capability
status: done
family: batch
tool: compo_status
ui: MCP：每个改动调用都带 `opId`；不确定是否执行过就问 `compo_status`
verify: compo validate <dir>
ps: PS 的动作没有幂等概念；差别：这是为不可靠网络设计的，重试安全。
---
# opId 幂等与状态查询

## 什么时候用

网络超时后最怕重复执行。同一个 opId 重发只会重放上次结果，不会改两遍。

## 三步上手

1. 生成一个 opId（每次逻辑操作一个）
2. 调用时带上
3. 超时就问 `compo_status`，再决定是否重发

## 参数怎么选

无独立参数——用工具选项栏或菜单里的值。

## 常见坑

- 不同操作复用同一个 opId 会拿到旧结果
- opId 只在同一工程内有效

## 和 PS 的差别

PS 的动作没有幂等概念；差别：这是为不可靠网络设计的，重试安全。

## 验证

```
compo validate <dir>
```
