(() => {
  'use strict';
  // Small-sample statistics for replicate packing runs: Student t and Welch's test.

  function logGamma(x) {
    // Lanczos approximation (g = 7, n = 9), accurate to ~1e-15 for x > 0.
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
      1.5056327351493116e-7];
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
    x -= 1;
    let a = c[0];
    const t = x + 7.5;
    for (let i = 1; i < 9; i++) a += c[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }

  // Continued fraction for the regularised incomplete beta function (modified Lentz).
  function betaFraction(a, b, x) {
    const tiny = 1e-300;
    let c = 1, d = 1 - ((a + b) * x) / (a + 1);
    d = Math.abs(d) < tiny ? 1 / tiny : 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
      d = 1 + aa * d; d = Math.abs(d) < tiny ? 1 / tiny : 1 / d;
      c = 1 + aa / c; c = Math.abs(c) < tiny ? tiny : c;
      h *= d * c;
      aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
      d = 1 + aa * d; d = Math.abs(d) < tiny ? 1 / tiny : 1 / d;
      c = 1 + aa / c; c = Math.abs(c) < tiny ? tiny : c;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-14) break;
    }
    return h;
  }

  function incompleteBeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    return x < (a + 1) / (a + b + 2)
      ? (front * betaFraction(a, b, x)) / a
      : 1 - (front * betaFraction(b, a, 1 - x)) / b;
  }

  function studentCdf(t, df) {
    if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
    const tail = 0.5 * incompleteBeta(df / (df + t * t), df / 2, 0.5);
    return t > 0 ? 1 - tail : tail;
  }

  function studentQuantile(p, df) {
    if (!(p > 0 && p < 1 && df > 0)) throw new Error('t 分布参数无效。');
    let lo = -1e3, hi = 1e3;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (studentCdf(mid, df) < p) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Half-width of the two-sided 95 % confidence interval of a mean.
  function meanInterval(sd, n, level = 0.95) {
    if (!(n > 1) || !(sd >= 0)) return null;
    return studentQuantile(1 - (1 - level) / 2, n - 1) * sd / Math.sqrt(n);
  }

  // Welch's unequal-variance t test, two-sided.
  function welch(a, b) {
    if (!(a.n > 1 && b.n > 1)) return null;
    const va = (a.sd * a.sd) / a.n, vb = (b.sd * b.sd) / b.n, se = Math.sqrt(va + vb);
    if (!(se > 0)) return { t: a.mean === b.mean ? 0 : Infinity, df: a.n + b.n - 2, p: a.mean === b.mean ? 1 : 0 };
    const t = (a.mean - b.mean) / se;
    const df = (va + vb) ** 2 / ((va * va) / (a.n - 1) + (vb * vb) / (b.n - 1));
    return { t, df, p: 2 * (1 - studentCdf(Math.abs(t), df)) };
  }

  function shuffle(items, seed = Date.now()) {
    let a = seed >>> 0 || 1;
    const random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  const api = { logGamma, incompleteBeta, studentCdf, studentQuantile, meanInterval, welch, shuffle };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackStats = api;
})();
