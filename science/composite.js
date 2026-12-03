(() => {
  'use strict';
  // Filler recipe → composite formulation with a matrix (resin). Void-free composite assumed.

  const positive = (x) => Number.isFinite(x) && x > 0;

  /**
   * powders: [{ name, volume (fraction of filler solids), density (g/cm³) }]
   * matrixDensity: g/cm³
   * loading: { basis: 'volume' | 'mass', value: 0–1 }  filler share of the composite
   * batch: { basis: 'composite' | 'filler', mass: g } optional
   */
  function formulate({ powders, matrixDensity, loading, batch = null }) {
    if (!powders.length) throw new Error('没有可换算的粉体配比。');
    if (powders.some((p) => p.volume > 0 && !positive(p.density)))
      throw new Error('请先为配方中占比大于零的粉体填写真密度。');
    if (!positive(matrixDensity)) throw new Error('基体密度须为正数（g/cm³）。');
    if (!(loading && loading.value > 0 && loading.value < 1))
      throw new Error('填料含量须在 0 与 100% 之间。');
    const used = powders.map((p) => (p.volume > 0 ? p : { ...p, density: p.density ?? 0 }));
    // Mean filler density on a volume basis.
    const fillerDensity = used.reduce((sum, p) => sum + p.volume * (p.density || 0), 0);
    const phi = loading.basis === 'mass'
      ? loading.value / fillerDensity / (loading.value / fillerDensity + (1 - loading.value) / matrixDensity)
      : loading.value;
    const density = phi * fillerDensity + (1 - phi) * matrixDensity;
    const fillerMass = (phi * fillerDensity) / density;
    let total = null;
    if (batch && positive(batch.mass)) total = batch.basis === 'filler' ? batch.mass / fillerMass : batch.mass;
    const rows = used.map((p) => {
      const massFraction = (phi * p.volume * (p.density || 0)) / density;
      return {
        name: p.name,
        fillerVolume: p.volume,
        compositeVolume: phi * p.volume,
        compositeMass: massFraction,
        mass: total === null ? null : massFraction * total,
      };
    });
    const matrix = {
      name: '基体',
      fillerVolume: null,
      compositeVolume: 1 - phi,
      compositeMass: ((1 - phi) * matrixDensity) / density,
      mass: total === null ? null : (((1 - phi) * matrixDensity) / density) * total,
    };
    return { phi, fillerMass, fillerDensity, density, total, rows, matrix,
      volume: total === null ? null : total / density };
  }

  /**
   * Lewis–Nielsen estimate of composite thermal conductivity.
   * kc/km = (1 + A·B·φ) / (1 − B·ψ·φ), B = (kf/km − 1)/(kf/km + A), ψ = 1 + φ(1 − φm)/φm².
   * Mixed fillers use the volume-weighted filler conductivity (a simplification).
   */
  function lewisNielsen({ km, kf, phi, phiMax, shape = 1.5 }) {
    if (!positive(km) || !positive(kf)) throw new Error('请填写基体和填料的导热系数（W/m·K）。');
    if (!(phi > 0 && phi < 1)) throw new Error('填料体积分数须在 0 与 1 之间。');
    if (!(phiMax > 0 && phiMax <= 1)) throw new Error('最大堆积分数 φm 须在 0 与 1 之间。');
    if (!(shape > 0)) throw new Error('形状因子 A 须为正数。');
    const ratio = kf / km;
    const B = (ratio - 1) / (ratio + shape);
    const psi = 1 + (phi * (1 - phiMax)) / (phiMax * phiMax);
    const denominator = 1 - B * psi * phi;
    if (phi >= phiMax || !(denominator > 0)) {
      return { k: null, valid: false, message: '填料体积分数已达到或超过 φm，Lewis–Nielsen 模型不再适用。' };
    }
    return { k: (km * (1 + shape * B * phi)) / denominator, valid: true, B, psi };
  }

  // Where an electrically conductive filler sits in the size distribution decides how it connects.
  function conductorReport({ powders, phi }) {
    const conductive = powders.filter((p) => p.role === 'conductive' && p.volume > 0);
    if (!conductive.length) return null;
    const others = powders.filter((p) => p.role !== 'conductive' && p.volume > 0);
    const share = conductive.reduce((sum, p) => sum + p.volume, 0);
    const compositeShare = phi === null ? null : phi * share;
    const d50 = (list) => {
      const total = list.reduce((s, p) => s + p.volume, 0);
      return Math.exp(list.reduce((s, p) => s + p.volume * Math.log(p.d50), 0) / total);
    };
    let position = null;
    if (others.length && conductive.every((p) => positive(p.d50)) && others.every((p) => positive(p.d50))) {
      const ratio = d50(conductive) / d50(others);
      position = ratio < 0.3 ? 'fine' : ratio > 3 ? 'coarse' : 'similar';
    }
    const notes = [];
    if (position === 'fine') {
      notes.push('导电填料明显细于其余填料，会进入粗颗粒间隙。这种“隔离网络”可在较低的总导电含量下连通：需要导电时有利，要求绝缘时风险较高。');
    } else if (position === 'coarse') {
      notes.push('导电填料明显粗于其余填料，细粉会把导电颗粒彼此隔开，连通通常需要更高含量。');
    } else if (position === 'similar') {
      notes.push('导电填料与其余填料粒径相近，连通性主要取决于其体积分数和颗粒形状。');
    }
    notes.push('级配和 CPM 只描述堆积，不预测导电逾渗。球形颗粒的逾渗阈值常在十几到三十多个体积百分数，片状和纤维状低得多。请用体积电阻率实测确认。');
    return { share, compositeShare, position, notes };
  }

  const api = { formulate, lewisNielsen, conductorReport };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackComposite = api;
})();
