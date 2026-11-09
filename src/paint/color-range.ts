/**
 * PS Select > Color Range — the mask falloff, extracted VERBATIM from the
 * editor's Selection.colorRange (which now delegates here) so the op and
 * the editor agree bit-for-bit. Per pixel: normalized RGB distance to the
 * sample; full reveal within the inner band (fuzziness% × 2.55 × 1.5 RGB
 * units), linear falloff to zero at twice the band.
 */
export function colorRangeMask(
  rgba: Uint8ClampedArray, W: number, H: number,
  sample: [number, number, number], fuzziness: number,
): Uint8Array {
  const [sr, sg, sb] = sample;
  const band = Math.max(1, fuzziness * 2.55 * 1.5); // inner radius, RGB units
  const next = new Uint8Array(W * H);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    const dr = rgba[i] - sr;
    const dg = rgba[i + 1] - sg;
    const db = rgba[i + 2] - sb;
    const d = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
    if (d <= band) next[p] = 255;
    else if (d < band * 2) next[p] = Math.round(255 * (1 - (d - band) / band));
  }
  return next;
}
