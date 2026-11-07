# Skill: 印刷海报 CMYK 构建 (print CMYK build) — print-001

**For the agent**: `render --cmyk` produces the print-ready separation
(RSWOP, SamplesPerPixel 4); the ink-coverage discipline = the total ink
≤400% (probe via PIL's CMYK decode); the full-bleed edges = the bg color
at the extreme pixels (no white margin).

**For the human**: the CMYK build through 编辑 → 转换配置文件 (RSWOP),
the total ink limit watched in the info panel, the bleed = 3mm beyond the
trim.
