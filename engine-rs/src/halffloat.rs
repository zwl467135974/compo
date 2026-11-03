//! IEEE 754 binary16 ⇄ float32 (src/halffloat.ts verbatim): portable bit
//! math with round-to-nearest-even — Compositor's DeepPixels.c deep_half /
//! deep_to_half.

/// binary16 bits → float value (subnormals exact, inf/nan preserved).
pub fn half_to_float(bits: u16) -> f32 {
    let sign = ((bits >> 15) & 1) as u32;
    let exponent = ((bits >> 10) & 0x1f) as u32;
    let mantissa = (bits & 0x3ff) as u32;
    if exponent == 0 {
        // zero or subnormal: mantissa × 2⁻²⁴
        let value = mantissa as f32 * (1.0 / 16777216.0);
        if sign != 0 { -value } else { value }
    } else if exponent == 31 {
        f32::from_bits((sign << 31) | 0x7f80_0000 | (mantissa << 13))
    } else {
        f32::from_bits((sign << 31) | ((exponent + 112) << 23) | (mantissa << 13))
    }
}

/// float value → binary16 bits, rounding to nearest (ties to even).
pub fn float_to_half(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32;
    let mantissa = bits & 0x007f_ffff;
    if exponent == 0xff {
        return sign | 0x7c00 | if mantissa != 0 { 0x200 } else { 0 };
    }
    let e = exponent - 127 + 15;
    if e >= 31 {
        return sign | 0x7c00; // overflow → inf
    }
    if e <= 0 {
        // subnormal or zero
        if e < -10 {
            return sign;
        }
        let m = mantissa | 0x800000;
        let shift = (14 - e) as u32;
        let mut half = (m >> shift) as u16;
        let rest = m & ((1u32 << shift) - 1);
        let halfway = 1u32 << (shift - 1);
        if rest > halfway || (rest == halfway && (half & 1) != 0) {
            half += 1;
        }
        return sign | half;
    }
    let mut half = sign | ((e as u16) << 10) | ((mantissa >> 13) as u16);
    let rest = mantissa & 0x1fff;
    if rest > 0x1000 || (rest == 0x1000 && (half & 1) != 0) {
        half += 1;
    }
    half
}
