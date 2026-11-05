# Task-corpus pilot (Phase 1)

The e-commerce listing pilot loop: real tasks → agent playback → probe acceptance.


[中文](README.md)



## 试点一：ecom-001 白底主图

- 任务卡：`ecom-001/TASK.zh-CN.md`（素材/交付/验收仪器）
- 参考解法：`ecom-001/reference-run.json`（agent 的 ops 管线），
  `npx tsx src/cli.ts batch ecom-001/reference-run.json`（在仓库根运行——
  脚本里的 imageSource 路径相对仓库根）后把 `deliverable.png` 拷入案例目录
- 验收：`npx tsx scripts/task-pilot-accept.ts ecom-001` → 6/6 PASS

## 方法

每个失败要么是软件缺陷（修 compo）要么是技能缺陷（修任务卡/验收条）。
验收仪器全部为 probe 数字判据（像素/区域统计），不接受目测。
