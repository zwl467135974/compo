# Run — <date> — <material-stem>

- **material 材料:** ../materials/raw/<file> (sha256 <prefix>…, tier <T1|T2|T3>)
- **model 模型:** <u2net | u2netp | birefnet_lite | manual path>
- **executor 执行者:** <agent <tool/version> | human>

## Op chain 算子链

```
<the exact commands / ops applied, in order>
```

## Engine cross-check 引擎互证

```
compo probe <run> --subject
<paste output>
```

## Instrument verdict 验收结论

```json
<white-bg.mjs output>
```

## Human clauses 人工条款

| clause | verdict | reason |
|---|---|---|
| no watermark/logo/text | | |
| front-facing | | |
| apparel: no mannequin/hanger | | |
| not over-edited | | |

## Attribution 归因 (mandatory if any failure)

- **verdict:** software defect | skill defect
- **evidence:** <which clause, which probe/number>
- **action:** <commit link for the fix | skill/card diff link>
- **status:** open | fixed | trained

## Outcome 结果

<one line: pass / fail-with-attribution / retry-scheduled>
