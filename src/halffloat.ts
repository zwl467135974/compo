/**
 * IEEE 754 binary16 ⇄ float32, portable bit math with round-to-nearest-even
 * — a port of Compositor's DeepPixels.c deep_half/deep_to_half. The editor
 * needs it too (EXR decode in the WebView), so no node-only types appear.
 */

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** binary16 bits → float value (subnormals exact, inf/nan preserved). */
export function halfToFloat(bits: number): number {
  const sign = (bits >> 15) & 1;
  const exponent = (bits >> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  if (exponent === 0) {
    // zero or subnormal: mantissa × 2⁻²⁴
    const value = mantissa * (1 / 16777216);
    return sign ? -value : value;
  }
  if (exponent === 31) {
    u32[0] = (sign << 31) | 0x7f800000 | (mantissa << 13);
    return f32[0];
  }
  u32[0] = (sign << 31) | ((exponent + 112) << 23) | (mantissa << 13);
  return f32[0];
}

/** float value → binary16 bits, rounding to nearest (ties to even). */
export function floatToHalf(value: number): number {
  f32[0] = value;
  const bits = u32[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  const mantissa = bits & 0x7fffff;
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  const e = exponent - 127 + 15;
  if (e >= 31) return sign | 0x7c00; // overflow → inf
  if (e <= 0) {
    // subnormal or zero
    if (e < -10) return sign;
    const m = mantissa | 0x800000;
    const shift = 14 - e;
    let half = m >>> shift;
    const rest = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rest > halfway || (rest === halfway && (half & 1))) half += 1;
    return sign | half;
  }
  let half = sign | (e << 10) | (mantissa >>> 13);
  const rest = mantissa & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && (half & 1))) half += 1;
  return half;
}
