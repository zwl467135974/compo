# PROGRESS — ecommerce-listing direction 进度与队列

Working rules agreed with the project owner (2026-10-31):
**one task at a time, to completion** — the task queue below runs strictly
serially; a task closes only when its card + acceptance + full material
runs + records are done, then the next opens. Defects found along the way
are RECORDED into the fix queue, not fixed mid-task (unless they block the
current task entirely). Nothing gets dropped: everything listed here gets
done, in order.

与所有者约定的推进纪律(2026-10-31):**一次一项,做完为止**——下方任务
队列严格串行;一项任务在其卡 + 验收器 + 全素材执行 + 记录齐备后才收口,
然后才开下一项。执行途中发现的问题一律记入待修队列,不在任务中途修
(除非完全阻塞当前任务)。列出的每一项都会逐个完成,没有例外。

## Task queue 任务队列 (serial 串行)

| # | task 任务 | status 状态 | runs 执行 |
|---|---|---|---|
| T01 | cutout → white 抠图换白底 | **DONE** ✅ | 7/7 materials, 4 PASS / 3 attributed FAIL — runs/2026-10-31-* |
| T02 | transparent variant 透明底图 | **DONE** ✅ | 5 PASS / 2 attributed SKIP (shared matte; alpha instrument) — T02-transparent/runs/ |
| T03 | shadow & reflection 投影/倒影合成 | **DONE** ✅ (projection half; reflection variant folded into F8 follow-up) | 5 PASS / 2 attributed SKIP — T03-shadow/runs/; F8 acceptance designed + landed as accept/shadow.mjs |
| T04 | benefit frames 主图 2–4 卖点图 | **DONE** ✅ | 5/5 PASS — T04-benefit-frames/runs/; F9 answered: CJK type NOT gating; F10 raised (fringe glows on dark bg) |
| T05 | detail long-page 详情页长图 | **DONE** ✅ | 5/5 PASS — T05-detail-longpage/runs/; sidecar-spec pattern (generator declares, instrument verifies) |
| T06 | batch normalize 批量规格化 | **DONE** ✅ | batch 5/5 with independent re-verification — T06-batch/batch-report.json |
| T07 | ad variants 推广图变体 | **DONE** ✅ | 15/15 PASS (5 materials × 3 variants, subject-hash consistency) — T07-ad-variants/runs/ |
| — | **方向任务队列 T01–T07 全部完成** | ✅ | **人审门第一轮(2026-10-31):边角毛躁,交付不通过——根因归因:修边工序缺失(技能)+ 修边标准未定义(审美)+ F3 底层**。修边管线落地(erode shift-edge + feather 抗锯齿 + 色相靶向去污 + cleanMatte defringe + keep-largest 保羽化),验收器加边质量条款(E1 零彩边/E2 过渡),全梯重跑通过,**已重新交人工确认(F12 二轮)** |

## Fix queue 待修队列 (recorded, deferred; fix AFTER the queue or when blocking)

| # | item 项 | source 来源 | kind |
|---|---|---|---|
| F1 | ~~RGB JPEG export~~ | T01 run#1 | **FIXED** ✅ render -o out.jpg |
| F2 | ~~native-size mask painting~~ | T01 run#1 | **FIXED** ✅ linked-transform mapping |
| F3 | promptable matting (box/point hint) — u2net chose pavement over the shoe in a cluttered scene | T01 run#6a | capability |
| F4 | magic-wand / color-key op (UI-only today; the agent had to bring its own tool) | T01 run#2 | agent surface |
| F5 | birefnet_lite tier not bundled (hair/translucency/low-contrast) | T01 run#2 | model tier |
| F6 | product/props semantic step — the flow needs the product stated per task card + prop-erase passes | T01 run#5 | flow/skill |
| F7 | material reshoots: watch (low contrast) + urban (clutter) — or human path work | T01 runs#2/#6a | materials |
| F8 | shadow/reflection naturalness acceptance instrument (needed before T03 opens) | map open items | acceptance design |
| F9 | CJK typography depth check (T04 卖点图 is text-heavy; type may gate) | map open items | verify in T04 |
| F10 | transparent-deliverable edge fringe (warm halo on mask edges) — `cleanMatte` defringe pass | T02 run#1 | polish/flow |
| F11 | Node-side text rasterization missing — a text layer needs imageFile pixels + live spec; agents must bring their own canvas fillText (T04/T05/T07 workaround) — an op-level text-create (rasterize spec → imageFile) closes it | T04 build | agent surface |
| F12 | 方向人工确认门 — 全部成品已入库,待所有者逐一目检(通过/不通过以人工确认为准) | direction closure | human gate |

## Material tier notes (stable, from T01) 素材档位结论

- T1 usable: headphones-yellow, perfume-pink, sneaker-red
- T2 usable: sneaker-soft (props caveat → F6)
- HARD (agent flow blocked): watch-gray (low contrast), sneaker-urban
  (clutter) — carried as attributed skips until F3/F5/F7 land
- T3 usable: display-multi-object (product set, --multi-ok)
