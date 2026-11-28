//! V8's `Math.sin`, `Math.cos` and `Math.atan2` — fdlibm's kernels, as V8
//! 13.6 (Node 24) computes them (`src/base/ieee754.cc` in the V8 sources:
//! `sin`, `cos`, `atan`, `atan2`, `__ieee754_rem_pio2`, `__kernel_sin`,
//! `__kernel_cos`). Not the platform's libm: the two differ in the last bit
//! on about one input in eighty (measured: 231 sin, 253 cos and 2480 atan2 of
//! 20 000), and a planner built on them — `field_strokes` — must agree with
//! the TS engine's plan stroke for stroke and point for point. Ported
//! operation for operation, each double rounded as IEEE rounds it; Rust
//! contracts nothing, as V8's build does not.
//!
//! V8 moved these to LLVM's libm in 2026. A Node that carries it still plans
//! the same strokes for practical purposes — a last-bit difference in a
//! direction moves a stored point about once in 5·10⁸ — but it is no longer
//! this code bit for bit; `scripts/rust-field-strokes-parity.mjs` would say
//! so.

/// the high 32 bits of a double, as a signed word (fdlibm's GET_HIGH_WORD)
fn high(x: f64) -> i32 {
    (x.to_bits() >> 32) as i32
}

/// the low 32 bits (GET_LOW_WORD)
fn low(x: f64) -> u32 {
    x.to_bits() as u32
}

/// a double from its two words (INSERT_WORDS)
fn from_words(hi: i32, lo: u32) -> f64 {
    f64::from_bits(((hi as u32 as u64) << 32) | lo as u64)
}

/// fdlibm's __kernel_sin on [−π/4, π/4]; `y` the tail of `x`, `iy` whether
/// it counts
fn kernel_sin(x: f64, y: f64, iy: bool) -> f64 {
    const HALF: f64 = 5.00000000000000000000e-01; /* 0x3FE00000, 0x00000000 */
    const S1: f64 = -1.66666666666666324348e-01; /* 0xBFC55555, 0x55555549 */
    const S2: f64 = 8.33333333332248946124e-03; /* 0x3F811111, 0x1110F8A6 */
    const S3: f64 = -1.98412698298579493134e-04; /* 0xBF2A01A0, 0x19C161D5 */
    const S4: f64 = 2.75573137070700676789e-06; /* 0x3EC71DE3, 0x57B1FE7D */
    const S5: f64 = -2.50507602534068634195e-08; /* 0xBE5AE5E6, 0x8A2B9CEB */
    const S6: f64 = 1.58969099521155010221e-10; /* 0x3DE5D93A, 0x5ACFD57C */

    let mut ix = high(x);
    ix &= 0x7FFF_FFFF;
    if ix < 0x3E400000 && (x as i32) == 0 {
        return x; // generate inexact
    }
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    if !iy {
        x + v * (S1 + z * r)
    } else {
        x - ((z * (HALF * y - v * r) - y) - v * S1)
    }
}

/// fdlibm's __kernel_cos on [−π/4, π/4]; `y` the tail of `x`
fn kernel_cos(x: f64, y: f64) -> f64 {
    const ONE: f64 = 1.00000000000000000000e+00; /* 0x3FF00000, 0x00000000 */
    const C1: f64 = 4.16666666666666019037e-02; /* 0x3FA55555, 0x5555554C */
    const C2: f64 = -1.38888888888741095749e-03; /* 0xBF56C16C, 0x16C15177 */
    const C3: f64 = 2.48015872894767294178e-05; /* 0x3EFA01A0, 0x19CB1590 */
    const C4: f64 = -2.75573143513906633035e-07; /* 0xBE927E4F, 0x809C52AD */
    const C5: f64 = 2.08757232129817482790e-09; /* 0x3E21EE9E, 0xBDB4B1C4 */
    const C6: f64 = -1.13596475577881948265e-11; /* 0xBDA8FAE9, 0xBE8838D4 */

    let mut ix = high(x);
    ix &= 0x7FFF_FFFF;
    if ix < 0x3E400000 && (x as i32) == 0 {
        return ONE; // generate inexact
    }
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    if ix < 0x3FD33333 {
        ONE - (0.5 * z - (z * r - x * y))
    } else {
        let qx = if ix > 0x3FE90000 {
            0.28125
        } else {
            from_words(ix - 0x0020_0000, 0) // x/4
        };
        let iz = 0.5 * z - qx;
        let a = ONE - qx;
        a - (iz - (z * r - x * y))
    }
}

/// scalbn over the exponents the reduction uses: an exact power of two
fn scalbn(x: f64, n: i32) -> f64 {
    x * (2.0f64).powi(n)
}

/// fdlibm's __ieee754_rem_pio2: x − n·π/2 as `n` and the pair (y₀, y₁) that
/// sums to it
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    const HALF: f64 = 5.00000000000000000000e-01; /* 0x3FE00000, 0x00000000 */
    const INVPIO2: f64 = 6.36619772367581382433e-01; /* 0x3FE45F30, 0x6DC9C883 */
    const PIO2_1: f64 = 1.57079632673412561417e+00; /* 0x3FF921FB, 0x54400000 */
    const PIO2_1T: f64 = 6.07710050650619224932e-11; /* 0x3DD0B461, 0x1A626331 */
    const PIO2_2: f64 = 6.07710050630396597660e-11; /* 0x3DD0B461, 0x1A600000 */
    const PIO2_2T: f64 = 2.02226624879595063154e-21; /* 0x3BA3198A, 0x2E037073 */
    const PIO2_3: f64 = 2.02226624871116645580e-21; /* 0x3BA3198A, 0x2E000000 */
    const PIO2_3T: f64 = 8.47842766036889956997e-32; /* 0x397B839A, 0x252049C1 */
    /// the high word of x for each n where the first rounding cancels
    const NPIO2_HW: [i32; 32] = [
        0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C,
        0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C,
        0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A,
        0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C,
        0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB,
        0x404858EB, 0x404921FB,
    ];

    let hx = high(x);
    let ix = hx & 0x7FFF_FFFF;
    if ix <= 0x3FE921FB {
        return (0, x, 0.0); // |x| ~<= pi/4, no need for reduction
    }
    if ix >= 0x7FF00000 {
        return (0, x - x, x - x); // x is Inf or NaN
    }
    if ix < 0x4002D97C {
        // |x| < 3π/4: the special case with n = ±1
        if hx > 0 {
            let z = x - PIO2_1;
            if ix != 0x3FF921FB {
                let y0 = z - PIO2_1T; // 33 + 53 bits of π are enough
                return (1, y0, (z - y0) - PIO2_1T);
            } else {
                let z = z - PIO2_2; // near π/2: 33 + 33 + 53 bits
                let y0 = z - PIO2_2T;
                return (1, y0, (z - y0) - PIO2_2T);
            }
        } else {
            let z = x + PIO2_1;
            if ix != 0x3FF921FB {
                let y0 = z + PIO2_1T;
                return (-1, y0, (z - y0) + PIO2_1T);
            } else {
                let z = z + PIO2_2;
                let y0 = z + PIO2_2T;
                return (-1, y0, (z - y0) + PIO2_2T);
            }
        }
    } else if ix <= 0x413921FB {
        // |x| ~<= 2¹⁹·π/2, medium size
        let mut t = x.abs();
        let n = (t * INVPIO2 + HALF) as i32;
        let f = n as f64;
        let mut r = t - f * PIO2_1;
        let mut w = f * PIO2_1T; // first round, good to 85 bits
        let y0;
        if n < 32 && ix != NPIO2_HW[(n - 1) as usize] {
            y0 = r - w; // quick check: no cancellation
        } else {
            let j = ix >> 20;
            let mut y = r - w;
            let mut i = j - ((high(y) >> 20) & 0x7FF);
            if i > 16 {
                // second iteration, good to 118 bits
                t = r;
                w = f * PIO2_2;
                r = t - w;
                w = f * PIO2_2T - ((t - r) - w);
                y = r - w;
                i = j - ((high(y) >> 20) & 0x7FF);
                if i > 49 {
                    // third iteration, 151 bits: covers every case
                    t = r;
                    w = f * PIO2_3;
                    r = t - w;
                    w = f * PIO2_3T - ((t - r) - w);
                    y = r - w;
                }
            }
            y0 = y;
        }
        let y1 = (r - y0) - w;
        return if hx < 0 { (-n, -y0, -y1) } else { (n, y0, y1) };
    }
    // all other (large) arguments: |x| in 24-bit pieces, times 2/π bit by bit
    let e0 = (ix >> 20) - 1046; // e0 = ilogb(z) − 23
    let mut z = from_words(ix.wrapping_sub(e0.wrapping_shl(20)), low(x));
    let mut tx = [0f64; 3];
    for t in tx.iter_mut().take(2) {
        *t = (z as i32) as f64;
        z = (z - *t) * TWO24;
    }
    tx[2] = z;
    let mut nx = 3;
    while tx[nx - 1] == 0.0 {
        nx -= 1; // skip a zero term
    }
    let (n, y0, y1) = kernel_rem_pio2(&tx, e0, nx);
    if hx < 0 {
        (-n, -y0, -y1)
    } else {
        (n, y0, y1)
    }
}

const TWO24: f64 = 1.67772160000000000000e+07; /* 0x41700000, 0x00000000 */

/// 2/π as 24-bit words, 396 hex digits of it (fdlibm's table, as V8 carries it)
const TWO_OVER_PI: [i32; 66] = [
    0xA2F983, 0x6E4E44, 0x1529FC, 0x2757D1, 0xF534DD, 0xC0DB62, 0x95993C,
    0x439041, 0xFE5163, 0xABDEBB, 0xC561B7, 0x246E3A, 0x424DD2, 0xE00649,
    0x2EEA09, 0xD1921C, 0xFE1DEB, 0x1CB129, 0xA73EE8, 0x8235F5, 0x2EBB44,
    0x84E99C, 0x7026B4, 0x5F7E41, 0x3991D6, 0x398353, 0x39F49C, 0x845F8B,
    0xBDF928, 0x3B1FF8, 0x97FFDE, 0x05980F, 0xEF2F11, 0x8B5A0A, 0x6D1F6D,
    0x367ECF, 0x27CB09, 0xB74F46, 0x3F669E, 0x5FEA2D, 0x7527BA, 0xC7EBE5,
    0xF17B3D, 0x0739F7, 0x8A5292, 0xEA6BFB, 0x5FB11F, 0x8D5D08, 0x560330,
    0x46FC7B, 0x6BABF0, 0xCFBC20, 0x9AF436, 0x1DA9E3, 0x91615E, 0xE61B08,
    0x659985, 0x5F14A0, 0x68408D, 0xFFD880, 0x4D7327, 0x310606, 0x1556CA,
    0x73A8C9, 0x60E27B, 0xC08C6B,
];

/// fdlibm's __kernel_rem_pio2 for doubles (`prec` 2): `x` is |x| in `nx`
/// 24-bit pieces with `x[0]·2^e0` its leading part; the answer is x·(2/π)
/// mod 8 as `n` and the remainder x − n·π/2 as (y₀, y₁)
fn kernel_rem_pio2(x: &[f64; 3], e0: i32, nx: usize) -> (i32, f64, f64) {
    const INIT_JK: [i32; 4] = [2, 3, 4, 6]; // initial value for jk, by precision
    const PIO2: [f64; 8] = [
        1.57079625129699707031e+00, /* 0x3FF921FB, 0x40000000 */
        7.54978941586159635335e-08, /* 0x3E74442D, 0x00000000 */
        5.39030252995776476554e-15, /* 0x3CF84698, 0x80000000 */
        3.28200341580791294123e-22, /* 0x3B78CC51, 0x60000000 */
        1.27065575308067607349e-29, /* 0x39F01B83, 0x80000000 */
        1.22933308981111328932e-36, /* 0x387A2520, 0x40000000 */
        2.73370053816464559624e-44, /* 0x36E38222, 0x80000000 */
        2.16741683877804819444e-51, /* 0x3569F31D, 0x00000000 */
    ];
    const TWON24: f64 = 5.96046447753906250000e-08; /* 0x3E700000, 0x00000000 */
    const PREC: usize = 2;

    let jk = INIT_JK[PREC];
    let jp = jk;

    let jx = nx as i32 - 1;
    let mut jv = (e0 - 3) / 24;
    if jv < 0 {
        jv = 0;
    }
    let mut q0 = e0 - 24 * (jv + 1);

    let mut f = [0f64; 20];
    let mut q = [0f64; 20];
    let mut fq = [0f64; 20];
    let mut iq = [0i32; 20];
    let mut fw;

    // f[0] to f[jx+jk], f[jx+jk] = ipio2[jv+jk]
    let mut j = jv - jx;
    for i in 0..=(jx + jk) {
        f[i as usize] = if j < 0 { 0.0 } else { TWO_OVER_PI[j as usize] as f64 };
        j += 1;
    }

    // q[0], q[1], … q[jk]
    for i in 0..=jk {
        fw = 0.0;
        for jj in 0..=jx {
            fw += x[jj as usize] * f[(jx + i - jj) as usize];
        }
        q[i as usize] = fw;
    }

    let mut jz = jk;
    let mut z;
    let mut n;
    let mut ih;
    'recompute: loop {
        // distill q[] into iq[], reversed
        let mut i = 0;
        j = jz;
        z = q[jz as usize];
        while j > 0 {
            fw = ((TWON24 * z) as i32) as f64;
            iq[i as usize] = (z - TWO24 * fw) as i32;
            z = q[(j - 1) as usize] + fw;
            i += 1;
            j -= 1;
        }

        // n
        z = scalbn(z, q0); // the actual value of z
        z -= 8.0 * (z * 0.125).floor(); // trim off the integer ≥ 8
        n = z as i32;
        z -= n as f64;
        ih = 0;
        if q0 > 0 {
            // iq[jz−1] decides n
            let i = iq[(jz - 1) as usize] >> (24 - q0);
            n += i;
            iq[(jz - 1) as usize] -= i << (24 - q0);
            ih = iq[(jz - 1) as usize] >> (23 - q0);
        } else if q0 == 0 {
            ih = iq[(jz - 1) as usize] >> 23;
        } else if z >= 0.5 {
            ih = 2;
        }

        if ih > 0 {
            // q > 0.5
            n += 1;
            let mut carry = 0;
            for i in 0..jz {
                let jj = iq[i as usize];
                if carry == 0 {
                    if jj != 0 {
                        carry = 1;
                        iq[i as usize] = 0x1000000 - jj;
                    }
                } else {
                    iq[i as usize] = 0xFFFFFF - jj;
                }
            }
            if q0 > 0 {
                // rare: one chance in 12
                match q0 {
                    1 => iq[(jz - 1) as usize] &= 0x7FFFFF,
                    2 => iq[(jz - 1) as usize] &= 0x3FFFFF,
                    _ => {}
                }
            }
            if ih == 2 {
                z = 1.0 - z;
                if carry != 0 {
                    z -= scalbn(1.0, q0);
                }
            }
        }

        // is a recomputation needed?
        if z == 0.0 {
            let mut or = 0i32;
            let mut i = jz - 1;
            while i >= jk {
                or |= iq[i as usize];
                i -= 1;
            }
            if or == 0 {
                let mut k = 1; // k: the number of terms needed
                while jk >= k && iq[(jk - k) as usize] == 0 {
                    k += 1;
                }
                // q[jz+1] to q[jz+k]
                for i in (jz + 1)..=(jz + k) {
                    f[(jx + i) as usize] = TWO_OVER_PI[(jv + i) as usize] as f64;
                    fw = 0.0;
                    for jj in 0..=jx {
                        fw += x[jj as usize] * f[(jx + i - jj) as usize];
                    }
                    q[i as usize] = fw;
                }
                jz += k;
                continue 'recompute;
            }
        }
        break;
    }

    if z == 0.0 {
        // chop off the zero terms
        jz -= 1;
        q0 -= 24;
        while iq[jz as usize] == 0 {
            jz -= 1;
            q0 -= 24;
        }
    } else {
        // break z into 24 bits if necessary
        z = scalbn(z, -q0);
        if z >= TWO24 {
            fw = ((TWON24 * z) as i32) as f64;
            iq[jz as usize] = (z - TWO24 * fw) as i32;
            jz += 1;
            q0 += 24;
            iq[jz as usize] = fw as i32;
        } else {
            iq[jz as usize] = z as i32;
        }
    }

    // the integer chunks as floating point
    fw = scalbn(1.0, q0);
    for i in (0..=jz).rev() {
        q[i as usize] = fw * iq[i as usize] as f64;
        fw *= TWON24;
    }

    // PIo2[0..=jp] · q[jz..=0]
    for i in (0..=jz).rev() {
        fw = 0.0;
        for k in 0..=jp {
            if k <= jz - i {
                fw += PIO2[k as usize] * q[(i + k) as usize];
            }
        }
        fq[(jz - i) as usize] = fw;
    }

    // compress fq[] into y[] (double precision)
    fw = 0.0;
    for i in (0..=jz).rev() {
        fw += fq[i as usize];
    }
    let y0 = if ih == 0 { fw } else { -fw };
    fw = fq[0] - fw;
    for i in 1..=jz {
        fw += fq[i as usize];
    }
    let y1 = if ih == 0 { fw } else { -fw };
    (n & 7, y0, y1)
}

/// V8's Math.sin
pub fn js_sin(x: f64) -> f64 {
    let ix = high(x) & 0x7FFF_FFFF;
    if ix <= 0x3FE921FB {
        return kernel_sin(x, 0.0, false);
    }
    if ix >= 0x7FF00000 {
        return x - x; // sin(Inf or NaN) is NaN
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_sin(y0, y1, true),
        1 => kernel_cos(y0, y1),
        2 => -kernel_sin(y0, y1, true),
        _ => -kernel_cos(y0, y1),
    }
}

/// V8's Math.cos
pub fn js_cos(x: f64) -> f64 {
    let ix = high(x) & 0x7FFF_FFFF;
    if ix <= 0x3FE921FB {
        return kernel_cos(x, 0.0);
    }
    if ix >= 0x7FF00000 {
        return x - x; // cos(Inf or NaN) is NaN
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_cos(y0, y1),
        1 => -kernel_sin(y0, y1, true),
        2 => -kernel_cos(y0, y1),
        _ => kernel_sin(y0, y1, true),
    }
}

/// fdlibm's atan
fn atan(x: f64) -> f64 {
    const ATANHI: [f64; 4] = [
        4.63647609000806093515e-01, /* 0x3FDDAC67, 0x0561BB4F */
        7.85398163397448278999e-01, /* 0x3FE921FB, 0x54442D18 */
        9.82793723247329054082e-01, /* 0x3FEF730B, 0xD281F69B */
        1.57079632679489655800e+00, /* 0x3FF921FB, 0x54442D18 */
    ];
    const ATANLO: [f64; 4] = [
        2.26987774529616870924e-17, /* 0x3C7A2B7F, 0x222F65E2 */
        3.06161699786838301793e-17, /* 0x3C81A626, 0x33145C07 */
        1.39033110312309984516e-17, /* 0x3C700788, 0x7AF0CBBD */
        6.12323399573676603587e-17, /* 0x3C91A626, 0x33145C07 */
    ];
    const AT: [f64; 11] = [
        3.33333333333329318027e-01,  /* 0x3FD55555, 0x5555550D */
        -1.99999999998764832476e-01, /* 0xBFC99999, 0x9998EBC4 */
        1.42857142725034663711e-01,  /* 0x3FC24924, 0x920083FF */
        -1.11111104054623557880e-01, /* 0xBFBC71C6, 0xFE231671 */
        9.09088713343650656196e-02,  /* 0x3FB745CD, 0xC54C206E */
        -7.69187620504482999495e-02, /* 0xBFB3B0F2, 0xAF749A6D */
        6.66107313738753120669e-02,  /* 0x3FB10D66, 0xA0D03D51 */
        -5.83357013379057348645e-02, /* 0xBFADDE2D, 0x52DEFD9A */
        4.97687799461593236017e-02,  /* 0x3FA97B4B, 0x24760DEB */
        -3.65315727442169155270e-02, /* 0xBFA2B444, 0x2C6A6C2F */
        1.62858201153657823623e-02,  /* 0x3F90AD3A, 0xE322DA11 */
    ];
    const ONE: f64 = 1.0;
    const HUGE: f64 = 1.0e300;

    let hx = high(x);
    let ix = hx & 0x7FFF_FFFF;
    if ix >= 0x44100000 {
        // |x| >= 2^66
        if ix > 0x7FF00000 || (ix == 0x7FF00000 && low(x) != 0) {
            return x + x; // NaN
        }
        // the additions are not constant-folded in the source (volatile);
        // rounded once either way
        return if hx > 0 { ATANHI[3] + ATANLO[3] } else { -ATANHI[3] - ATANLO[3] };
    }
    let mut x = x;
    let id: i32;
    if ix < 0x3FDC0000 {
        // |x| < 0.4375
        if ix < 0x3E400000 && HUGE + x > ONE {
            return x; // raise inexact
        }
        id = -1;
    } else {
        x = x.abs();
        if ix < 0x3FF30000 {
            if ix < 0x3FE60000 {
                id = 0; // 7/16 <= |x| < 11/16
                x = (2.0 * x - ONE) / (2.0 + x);
            } else {
                id = 1; // 11/16 <= |x| < 19/16
                x = (x - ONE) / (x + ONE);
            }
        } else if ix < 0x40038000 {
            id = 2; // |x| < 2.4375
            x = (x - 1.5) / (ONE + 1.5 * x);
        } else {
            id = 3; // 2.4375 <= |x| < 2^66
            x = -1.0 / x;
        }
    }
    // end of argument reduction
    let z = x * x;
    let w = z * z;
    // the sum from i = 0 to 10 of aT[i]·z^(i+1), in odd and even polynomials
    let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    if id < 0 {
        x - x * (s1 + s2)
    } else {
        let z = ATANHI[id as usize] - ((x * (s1 + s2) - ATANLO[id as usize]) - x);
        if hx < 0 { -z } else { z }
    }
}

/// V8's Math.atan2
pub fn js_atan2(y: f64, x: f64) -> f64 {
    // volatile in the source, so that `pi + tiny` is an addition and not a
    // constant: rounded once either way
    const TINY: f64 = 1.0e-300;
    const PI_O_4: f64 = 7.8539816339744827900E-01; /* 0x3FE921FB, 0x54442D18 */
    const PI_O_2: f64 = 1.5707963267948965580E+00; /* 0x3FF921FB, 0x54442D18 */
    const PI: f64 = 3.1415926535897931160E+00; /* 0x400921FB, 0x54442D18 */
    const PI_LO: f64 = 1.2246467991473531772E-16; /* 0x3CA1A626, 0x33145C07 */

    let hx = high(x);
    let lx = low(x);
    let ix = hx & 0x7FFF_FFFF;
    let hy = high(y);
    let ly = low(y);
    let iy = hy & 0x7FFF_FFFF;
    if ix > 0x7FF00000 || (ix == 0x7FF00000 && lx != 0)
        || iy > 0x7FF00000 || (iy == 0x7FF00000 && ly != 0)
    {
        return x + y; // x or y is NaN
    }
    if hx == 0x3FF00000 && lx == 0 {
        return atan(y); // x = 1.0
    }
    let mut m = ((hy >> 31) & 1) | ((hx >> 30) & 2); // 2·sign(x) + sign(y)

    if iy == 0 && ly == 0 {
        // y = 0
        return match m {
            0 | 1 => y,            // atan(±0, +anything) = ±0
            2 => PI + TINY,        // atan(+0, −anything) = π
            _ => -PI - TINY,       // atan(−0, −anything) = −π
        };
    }
    if ix == 0 && lx == 0 {
        // x = 0
        return if hy < 0 { -PI_O_2 - TINY } else { PI_O_2 + TINY };
    }
    if ix == 0x7FF00000 {
        // x is Inf
        if iy == 0x7FF00000 {
            return match m {
                0 => PI_O_4 + TINY,
                1 => -PI_O_4 - TINY,
                2 => 3.0 * PI_O_4 + TINY,
                _ => -3.0 * PI_O_4 - TINY,
            };
        }
        return match m {
            0 => 0.0,
            1 => -0.0,
            2 => PI + TINY,
            _ => -PI - TINY,
        };
    }
    if iy == 0x7FF00000 {
        // y is Inf
        return if hy < 0 { -PI_O_2 - TINY } else { PI_O_2 + TINY };
    }

    // y / x
    let k = (iy - ix) >> 20;
    let z;
    if k > 60 {
        z = PI_O_2 + 0.5 * PI_LO; // |y/x| > 2^60
        m &= 1;
    } else if hx < 0 && k < -60 {
        z = 0.0; // 0 > |y|/x > −2^−60
    } else {
        z = atan((y / x).abs()); // safe to compute y/x
    }
    match m {
        0 => z,                   // atan(+, +)
        1 => -z,                  // atan(−, +)
        2 => PI - (z - PI_LO),    // atan(+, −)
        _ => (z - PI_LO) - PI,    // atan(−, −)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    include!("js_trig_cases.rs");

    /// every constant as the bit pattern its source comment names
    #[test]
    fn constants_are_the_named_bits() {
        let at = [
            // kernel_sin
            (-1.66666666666666324348e-01_f64).to_bits(), 0xBFC5555555555549,
            (8.33333333332248946124e-03_f64).to_bits(), 0x3F8111111110F8A6,
            (-1.98412698298579493134e-04_f64).to_bits(), 0xBF2A01A019C161D5,
            (2.75573137070700676789e-06_f64).to_bits(), 0x3EC71DE357B1FE7D,
            (-2.50507602534068634195e-08_f64).to_bits(), 0xBE5AE5E68A2B9CEB,
            (1.58969099521155010221e-10_f64).to_bits(), 0x3DE5D93A5ACFD57C,
            // kernel_cos
            (4.16666666666666019037e-02_f64).to_bits(), 0x3FA555555555554C,
            (-1.38888888888741095749e-03_f64).to_bits(), 0xBF56C16C16C15177,
            (2.48015872894767294178e-05_f64).to_bits(), 0x3EFA01A019CB1590,
            (-2.75573143513906633035e-07_f64).to_bits(), 0xBE927E4F809C52AD,
            (2.08757232129817482790e-09_f64).to_bits(), 0x3E21EE9EBDB4B1C4,
            (-1.13596475577881948265e-11_f64).to_bits(), 0xBDA8FAE9BE8838D4,
            // rem_pio2
            (6.36619772367581382433e-01_f64).to_bits(), 0x3FE45F306DC9C883,
            (1.57079632673412561417e+00_f64).to_bits(), 0x3FF921FB54400000,
            (6.07710050650619224932e-11_f64).to_bits(), 0x3DD0B4611A626331,
            (6.07710050630396597660e-11_f64).to_bits(), 0x3DD0B4611A600000,
            (2.02226624879595063154e-21_f64).to_bits(), 0x3BA3198A2E037073,
            (2.02226624871116645580e-21_f64).to_bits(), 0x3BA3198A2E000000,
            (8.47842766036889956997e-32_f64).to_bits(), 0x397B839A252049C1,
            // atan
            (4.63647609000806093515e-01_f64).to_bits(), 0x3FDDAC670561BB4F,
            (7.85398163397448278999e-01_f64).to_bits(), 0x3FE921FB54442D18,
            (9.82793723247329054082e-01_f64).to_bits(), 0x3FEF730BD281F69B,
            (1.57079632679489655800e+00_f64).to_bits(), 0x3FF921FB54442D18,
            (2.26987774529616870924e-17_f64).to_bits(), 0x3C7A2B7F222F65E2,
            (3.06161699786838301793e-17_f64).to_bits(), 0x3C81A62633145C07,
            (1.39033110312309984516e-17_f64).to_bits(), 0x3C7007887AF0CBBD,
            (6.12323399573676603587e-17_f64).to_bits(), 0x3C91A62633145C07,
            (3.33333333333329318027e-01_f64).to_bits(), 0x3FD555555555550D,
            (-1.99999999998764832476e-01_f64).to_bits(), 0xBFC999999998EBC4,
            (1.42857142725034663711e-01_f64).to_bits(), 0x3FC24924920083FF,
            (-1.11111104054623557880e-01_f64).to_bits(), 0xBFBC71C6FE231671,
            (9.09088713343650656196e-02_f64).to_bits(), 0x3FB745CDC54C206E,
            (-7.69187620504482999495e-02_f64).to_bits(), 0xBFB3B0F2AF749A6D,
            (6.66107313738753120669e-02_f64).to_bits(), 0x3FB10D66A0D03D51,
            (-5.83357013379057348645e-02_f64).to_bits(), 0xBFADDE2D52DEFD9A,
            (4.97687799461593236017e-02_f64).to_bits(), 0x3FA97B4B24760DEB,
            (-3.65315727442169155270e-02_f64).to_bits(), 0xBFA2B4442C6A6C2F,
            (1.62858201153657823623e-02_f64).to_bits(), 0x3F90AD3AE322DA11,
            // atan2
            (7.8539816339744827900E-01_f64).to_bits(), 0x3FE921FB54442D18,
            (1.5707963267948965580E+00_f64).to_bits(), 0x3FF921FB54442D18,
            (3.1415926535897931160E+00_f64).to_bits(), 0x400921FB54442D18,
            (1.2246467991473531772E-16_f64).to_bits(), 0x3CA1A62633145C07,
        ];
        for (i, pair) in at.chunks(2).enumerate() {
            assert_eq!(pair[0], pair[1], "constant {i}");
        }
    }

    /// Node 24 (V8 13.6.233.10) over 300 000 pairs: the cases where V8's
    /// result is not the Windows libm's (a stride of them where there were
    /// many) and the specials — a port of any other libm differs here
    #[test]
    fn agrees_with_v8_where_the_platform_libm_does_not() {
        let bits = |s: &str| f64::from_bits(u64::from_str_radix(s, 16).unwrap());
        let lines = CASES.lines().count();
        for line in CASES.lines() {
            let mut it = line.split_ascii_whitespace();
            let (a, b) = (bits(it.next().unwrap()), bits(it.next().unwrap()));
            let (s, c, t) = (it.next().unwrap(), it.next().unwrap(), it.next().unwrap());
            assert_eq!(format!("{:016x}", js_sin(a).to_bits()), s, "sin({a:e})");
            assert_eq!(format!("{:016x}", js_cos(a).to_bits()), c, "cos({a:e})");
            assert_eq!(format!("{:016x}", js_atan2(a, b).to_bits()), t, "atan2({a:e}, {b:e})");
        }
        assert!(lines > 1000, "{lines} cases");
    }
}
