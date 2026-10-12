import io

# types.ts: additive text metadata
p = 'src/types.ts'
s = io.open(p, encoding='utf-8').read()
OLD = """/** Per-layer effects (v2, additive metadata)."""
NEW = """/** Editable text (additive metadata, T3): the layer's pixels are a
 *  rasterization of this spec; editing re-rasterizes. */
export interface TextSpec {
  content: string;
  /** CSS font family */
  font: string;
  /** px in document space */
  size: number;
  color: [number, number, number];
  align: 'left' | 'center' | 'right';
  /** paragraph box in document px (wraps); omitted = single line */
  boxW?: number;
  boxH?: number;
}

/** Per-layer effects (v2, additive metadata)."""
assert OLD in s
s = s.replace(OLD, NEW, 1)
OLD2 = """  /** v2: non-destructive layer effects (image layers only). */
  effects?: LayerEffects;
}"""
NEW2 = """  /** v2: non-destructive layer effects (image layers only). */
  effects?: LayerEffects;
  /** additive: editable text spec (image layers whose pixels are its raster) */
  text?: TextSpec;
}"""
assert OLD2 in s
s = s.replace(OLD2, NEW2, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('types ok')

# loader validation
p = 'src/loader.ts'
s = io.open(p, encoding='utf-8').read()
OLD3 = """      if (layer.effects !== undefined) validateEffects(layer.effects, `${label} (${layer.id})`, issues);"""
NEW3 = """      if (layer.effects !== undefined) validateEffects(layer.effects, `${label} (${layer.id})`, issues);
      const text = layer.text as Record<string, unknown> | undefined;
      if (text !== undefined) {
        if (typeof text.content !== 'string') issues.push(`${label}: text.content must be a string`);
        if (typeof text.font !== 'string' || text.font.length === 0) issues.push(`${label}: text.font must be a non-empty string`);
        if (!isFiniteNumber(text.size) || (text.size as number) < 1 || (text.size as number) > 1000) issues.push(`${label}: text.size must be in [1, 1000]`);
        const color = text.color as unknown;
        if (!Array.isArray(color) || color.length !== 3 || !color.every((c) => isFiniteNumber(c) && c >= 0 && c <= 255)) {
          issues.push(`${label}: text.color must be [r,g,b] in 0..255`);
        }
        if (text.align !== undefined && !['left', 'center', 'right'].includes(String(text.align))) {
          issues.push(`${label}: text.align must be left|center|right`);
        }
      }"""
assert OLD3 in s
s = s.replace(OLD3, NEW3, 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('loader ok')
