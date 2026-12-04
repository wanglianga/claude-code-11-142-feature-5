import { describe, expect, it } from 'vitest';
import {
  addC,
  c,
  divC,
  identityMatrix,
  matMul,
  mulC,
  SCALAR_MULTS_PER_MATRIX_MUL,
} from './complex';
import {
  expandGrid,
  gridSignature,
  makeLayer,
  makeProject,
  makeStack,
  quarterWaveExample,
  stackSignature,
  validateStack,
  type FilmProject,
  type FilmStack,
} from './model';
import {
  CONSERVATION_TOL,
  layerMatrix,
  orderedProduct,
  solveWavelength,
} from './solver';
import { ProductTreeForest } from './productTree';
import {
  checkProjectInputs,
  evaluateSpectrumSequential,
  evaluateSpectrumWithTree,
  reevaluateAfterLayerChange,
} from './spectrum';
import {
  buildFilmExport,
  parseFilmExport,
  recomputeFilmExport,
} from './export';

const NOW = 1_700_000_000_000;

function stackOf(layers: { n: number; d: number; id?: string }[], n0 = 1, ns = 4): FilmStack {
  return {
    id: 'stack_test',
    name: '测试膜系',
    n0,
    ns,
    layers: layers.map((l, i) => makeLayer({ id: l.id ?? `L${i}`, label: `L${i + 1}`, n: l.n, d: l.d })),
  };
}

describe('复数与复矩阵基础', () => {
  it('复数乘除与 (1+i)/(1-i)=i', () => {
    const z = divC(c(1, 1), c(1, -1));
    expect(z.re).toBeCloseTo(0, 12);
    expect(z.im).toBeCloseTo(1, 12);
    const p = mulC(c(2, 3), c(4, 5));
    expect(p.re).toBeCloseTo(-7, 12);
    expect(p.im).toBeCloseTo(22, 12);
    expect(addC(c(1, 2), c(3, -1))).toEqual({ re: 4, im: 1 });
  });

  it('矩阵乘法固定 8 次复标量乘，且单位矩阵为乘法单位元', () => {
    expect(SCALAR_MULTS_PER_MATRIX_MUL).toBe(8);
    const m = layerMatrix(2, 0.0625, 0.5);
    const id = identityMatrix();
    const l = matMul(id, m);
    const r = matMul(m, id);
    for (const k of ['a', 'b', 'c', 'd'] as const) {
      expect(l[k].re).toBeCloseTo(m[k].re, 12);
      expect(l[k].im).toBeCloseTo(m[k].im, 12);
      expect(r[k].re).toBeCloseTo(m[k].re, 12);
      expect(r[k].im).toBeCloseTo(m[k].im, 12);
    }
  });
});

describe('题面基准算例', () => {
  it('四分之一光学波长：n0=1, ns=4, n=2, d=0.0625, λ=0.5 → R≈0, T≈1', () => {
    const stack = stackOf([{ n: 2, d: 0.0625 }]);
    const res = solveWavelength(stack, 0.5);
    expect(res.ok).toBe(true);
    expect(res.failure).toBeNull();
    expect(res.R).toBeLessThan(1e-20);
    expect(res.T).toBeCloseTo(1, 10);
    expect(Math.abs(res.R + res.T - 1)).toBeLessThanOrEqual(CONSERVATION_TOL);
    // 解析公式 r=(n0·ns - n1²)/(n0·ns + n1²)=0
    expect(res.r!.re).toBeCloseTo(0, 10);
    expect(res.r!.im).toBeCloseTo(0, 10);
    // δ = 2π·2·0.0625/0.5 = π/2
    expect(res.phases[0].delta).toBeCloseTo(Math.PI / 2, 12);
  });

  it('去掉膜的裸界面：R=0.36, T=0.64', () => {
    const bare = stackOf([]);
    const res = solveWavelength(bare, 0.5);
    expect(res.ok).toBe(true);
    expect(res.R).toBeCloseTo(0.36, 10);
    expect(res.T).toBeCloseTo(0.64, 10);
    expect(res.r!.re).toBeCloseTo(-0.6, 10);
    expect(res.matrixMultiplications).toBe(0);
  });

  it('单层膜在非四分之一波长处 R 介于 0 与裸界面 0.36 之间且守恒', () => {
    const stack = stackOf([{ n: 2, d: 0.0625 }]);
    for (const wl of [0.3, 0.4, 0.6, 0.8, 1.0]) {
      const res = solveWavelength(stack, wl);
      expect(res.ok).toBe(true);
      expect(res.R).toBeGreaterThanOrEqual(0);
      expect(res.T).toBeGreaterThanOrEqual(0);
      expect(Math.abs(res.R + res.T - 1)).toBeLessThanOrEqual(CONSERVATION_TOL);
    }
  });
});

describe('零厚层、删层与层序', () => {
  it('厚度 0 的层矩阵严格为单位矩阵', () => {
    const m = layerMatrix(2.3, 0, 0.5);
    expect(m.a.re).toBeCloseTo(1, 14);
    expect(m.d.re).toBeCloseTo(1, 14);
    expect(m.b.im).toBeCloseTo(0, 14);
    expect(m.c.im).toBeCloseTo(0, 14);
  });

  it('设零厚与删层光谱逐点等效，但编辑身份（id/签名）独立', () => {
    const withZero = stackOf([
      { n: 1.8, d: 0.1, id: 'L0' },
      { n: 2.2, d: 0, id: 'L1' },
      { n: 1.6, d: 0.05, id: 'L2' },
    ]);
    const deleted = stackOf([
      { n: 1.8, d: 0.1, id: 'L0' },
      { n: 1.6, d: 0.05, id: 'L2' },
    ]);
    for (const wl of [0.3, 0.5, 0.9]) {
      const a = solveWavelength(withZero, wl);
      const b = solveWavelength(deleted, wl);
      expect(a.ok && b.ok).toBe(true);
      expect(a.R).toBeCloseTo(b.R, 12);
      expect(a.T).toBeCloseTo(b.T, 12);
    }
    // 编辑身份独立：层数不同、签名不同
    expect(withZero.layers.length).toBe(3);
    expect(deleted.layers.length).toBe(2);
    expect(stackSignature(withZero)).not.toBe(stackSignature(deleted));
    const warnings = validateStack(withZero).warnings;
    expect(warnings.some((w) => w.includes('厚度为 0'))).toBe(true);
  });

  it('矩阵不可交换：层序颠倒得到不同谱，且 orderedProduct 保持给定顺序', () => {
    const forward = stackOf([{ n: 1.5, d: 0.1, id: 'a' }, { n: 2.5, d: 0.2, id: 'b' }]);
    const reversed = stackOf([{ n: 2.5, d: 0.2, id: 'b' }, { n: 1.5, d: 0.1, id: 'a' }]);
    const rf = solveWavelength(forward, 0.55);
    const rr = solveWavelength(reversed, 0.55);
    expect(rf.R).not.toBeCloseTo(rr.R, 6);
    expect(stackSignature(forward)).not.toBe(stackSignature(reversed));

    // 直接验证 orderedProduct 不做交换：M1·M2 ≠ M2·M1
    const m1 = layerMatrix(1.5, 0.1, 0.55);
    const m2 = layerMatrix(2.5, 0.2, 0.55);
    const p12 = orderedProduct([m1, m2]).total;
    const p21 = orderedProduct([m2, m1]).total;
    const diff = Math.abs(p12.a.re - p21.a.re) + Math.abs(p12.a.im - p21.a.im);
    expect(diff).toBeGreaterThan(1e-9);
  });

  it('极薄层（d=1e-12）结果趋近裸界面且不触发失败', () => {
    const thin = stackOf([{ n: 2, d: 1e-12 }]);
    const res = solveWavelength(thin, 0.5);
    const bare = solveWavelength(stackOf([]), 0.5);
    expect(res.ok).toBe(true);
    expect(res.R).toBeCloseTo(bare.R, 8);
  });
});

describe('计算失败纪律（不截断、不掩盖）', () => {
  it('折射率非正/非有限 → 标记失败，R/T 为 NaN 而非截成 0~1', () => {
    const bad = stackOf([{ n: -2, d: 0.0625 }]);
    const res = solveWavelength(bad, 0.5);
    expect(res.ok).toBe(false);
    expect(res.failure).toContain('折射率');
    expect(Number.isNaN(res.R)).toBe(true);
    expect(Number.isNaN(res.T)).toBe(true);
    expect(res.total).toBeNull();
  });

  it('厚度为负 → 失败；波长非正 → 失败', () => {
    const negD = stackOf([{ n: 2, d: -0.01 }]);
    expect(solveWavelength(negD, 0.5).ok).toBe(false);
    const good = stackOf([{ n: 2, d: 0.0625 }]);
    expect(solveWavelength(good, 0).ok).toBe(false);
    expect(solveWavelength(good, NaN).ok).toBe(false);
  });

  it('所有成功点 R/T 非负且 R+T 与 1 之差 ≤ 1e-8', () => {
    const proj = quarterWaveExample();
    const ev = evaluateSpectrumSequential(proj.stackA, proj.grid, proj.target);
    expect(ev.allComputed).toBe(true);
    for (const p of ev.points) {
      expect(p.R).toBeGreaterThanOrEqual(0);
      expect(p.T).toBeGreaterThanOrEqual(0);
      expect(p.conservationGap).toBeLessThanOrEqual(1e-8);
    }
  });
});

describe('有序矩阵积树：复用、代价与陈旧拦截', () => {
  function alternating(k: number): FilmStack {
    return stackOf(
      Array.from({ length: k }, (_, i) => ({ n: i % 2 === 0 ? 1.5 : 2.5, d: 0.1 })),
      1,
      1.5,
    );
  }

  it('积树总矩阵与逐点顺序求解在全部波长上严格一致', () => {
    const stack = alternating(7);
    const grid = { start: 0.4, end: 0.8, points: 9 };
    const seq = evaluateSpectrumSequential(stack, grid, { rMin: 0, rMax: 1 });
    const { evaluation, forest } = evaluateSpectrumWithTree(stack, grid, { rMin: 0, rMax: 1 });
    expect(evaluation.points.length).toBe(seq.points.length);
    evaluation.points.forEach((p, i) => {
      expect(p.ok).toBe(true);
      expect(p.R).toBeCloseTo(seq.points[i].R, 12);
      expect(p.T).toBeCloseTo(seq.points[i].T, 12);
    });
    // k=7：内部节点 k-1=6 次矩阵乘法完成准备
    const ledger = forest.workLedger();
    expect(ledger[0].prepareMatrixMuls).toBe(6);
    expect(ledger[0].prepareScalarMuls).toBe(6 * 8);
  });

  it('同序改层只重算叶与祖先，工作量 O(log k) 且结果与全量重算一致', () => {
    const stack = alternating(20);
    const grid = { start: 0.3, end: 0.9, points: 11 };
    const { forest } = evaluateSpectrumWithTree(stack, grid, { rMin: 0, rMax: 1 });
    const before = forest.retainedState();
    expect(before.nodesPerTree).toBe(39); // 20 叶 + 19 内部

    const target = stack.layers[10];
    const changed: FilmStack = structuredClone(stack);
    changed.layers[10] = { ...target, d: 0.173 };
    const ev = reevaluateAfterLayerChange(forest, changed, { rMin: 0, rMax: 1 }, target.id, changed.layers[10].n, changed.layers[10].d);

    // 中点分裂积树中第 10 号叶的祖先路径为 4 个内部节点（深度 4，≤ceil(log2 20)=5）：
    // 每次改层每波长 4 次矩阵乘法，远少于全量准备的 19 次
    const ledger = forest.workLedger();
    const work = ledger[0].updates[0];
    expect(work.matrixMuls).toBe(4);
    expect(work.scalarMuls).toBe(32);
    expect(work.matrixMuls).toBeLessThan(19);
    expect(work.rebuiltNodes + work.reusedNodes).toBe(39);
    expect(work.rebuiltNodes).toBe(5);
    expect(work.reusedNodes).toBe(34);
    expect(forest.currentGeneration()).toBe(1);

    // 与从零顺序全量求解一致
    const fresh = evaluateSpectrumSequential(changed, grid, { rMin: 0, rMax: 1 });
    ev.points.forEach((p, i) => expect(p.R).toBeCloseTo(fresh.points[i].R, 12));
  });

  it('层序变化（重排/删层）时旧积树被拒绝，不得替新层序确认', () => {
    const stack = alternating(5);
    const grid = { start: 0.4, end: 0.8, points: 5 };
    const { forest } = evaluateSpectrumWithTree(stack, grid, { rMin: 0, rMax: 1 });
    const reordered: FilmStack = structuredClone(stack);
    const [first, ...rest] = reordered.layers;
    reordered.layers = [...rest, first];
    expect(() => forest.assertSameOrder(reordered)).toThrow(/层序/);
    expect(() =>
      reevaluateAfterLayerChange(forest, reordered, { rMin: 0, rMax: 1 }, reordered.layers[0].id, 2, 0.1),
    ).toThrow();
    // 未知层 id 同样拒绝
    expect(() => forest.updateLayer('ghost-id', 2, 0.1)).toThrow(/不在当前层序/);
  });

  it('更换波长网格必须重建新林，旧林不含新波长', () => {
    const stack = alternating(4);
    const g1 = { start: 0.4, end: 0.6, points: 3 };
    const g2 = { start: 0.7, end: 1.1, points: 5 };
    const f1 = new ProductTreeForest(stack, expandGrid(g1));
    const f2 = new ProductTreeForest(stack, expandGrid(g2));
    expect(f1.wavelengths).not.toContain(0.7);
    expect(() => f1.totalMatrix(0.7)).toThrow();
    expect(f2.wavelengths.length).toBe(5);
    expect(gridSignature(g1)).not.toBe(gridSignature(g2));
  });

  it('20 层重复结构：改中层 + 换网格后峰谷可检、准备/更新代价逐波长留存', () => {
    const stack = alternating(20);
    const grid = { start: 0.35, end: 0.85, points: 26 };
    const { evaluation, forest } = evaluateSpectrumWithTree(stack, grid, { rMin: 0, rMax: 1 });
    expect(evaluation.peak && evaluation.valley).toBeTruthy();
    expect(evaluation.peak!.R).toBeGreaterThanOrEqual(evaluation.valley!.R);

    const mid = stack.layers[10];
    const changed: FilmStack = structuredClone(stack);
    changed.layers[10] = { ...mid, d: 0.21 };
    reevaluateAfterLayerChange(forest, changed, { rMin: 0, rMax: 1 }, mid.id, 2.5, 0.21);
    const ledger = forest.workLedger();
    expect(ledger.length).toBe(26);
    for (const w of ledger) {
      expect(w.prepareMatrixMuls).toBe(19);
      expect(w.updates).toHaveLength(1);
      // 中点分裂下第 10 号叶深度为 4
      expect(w.updates[0].matrixMuls).toBe(4);
      expect(w.updates[0].matrixMuls).toBeLessThan(19);
    }
  });
});

describe('谱评估与合格判定', () => {
  it('只有全部网格点满足目标才合格；网格外波长不获验证', () => {
    const proj = quarterWaveExample();
    // 全网格上目标 [0,0.01]：只有 λ=0.5 附近满足，整体不合格
    const ev = evaluateSpectrumSequential(proj.stackA, proj.grid, { rMin: 0, rMax: 0.01 });
    expect(ev.qualified).toBe(false);
    expect(ev.violatingIndices.length).toBeGreaterThan(0);

    // 单点网格 λ=0.5：R≈0，合格
    const single = evaluateSpectrumSequential(proj.stackA, { start: 0.5, end: 0.5, points: 1 }, { rMin: 0, rMax: 0.01 });
    expect(single.qualified).toBe(true);
    expect(single.violatingIndices).toHaveLength(0);
  });

  it('存在计算失败点时绝不允许合格', () => {
    const bad = makeProject('坏输入', {
      stackA: makeStack('A', { n0: 1, ns: 4, layers: [makeLayer({ label: 'x', n: 0, d: 0.1 })] }),
      grid: { start: 0.4, end: 0.8, points: 5 },
      target: { rMin: 0, rMax: 1 },
    });
    const check = checkProjectInputs(bad);
    expect(check.ok).toBe(false);
    const ev = evaluateSpectrumSequential(bad.stackA, bad.grid, bad.target);
    expect(ev.allComputed).toBe(false);
    expect(ev.qualified).toBe(false);
  });

  it('两条求值路径（顺序/积树）经同一 derive 函数，峰谷一致', () => {
    const proj = quarterWaveExample();
    const seq = evaluateSpectrumSequential(proj.stackA, proj.grid, proj.target);
    const tree = evaluateSpectrumWithTree(proj.stackA, proj.grid, proj.target).evaluation;
    expect(tree.peak).toEqual(seq.peak);
    expect(tree.valley).toEqual(seq.valley);
    expect(tree.qualified).toBe(seq.qualified);
  });
});

describe('导出 JSON 与独立读回重算', () => {
  it('零层、层序颠倒、极薄层、改中层的导出均可独立重算复现', () => {
    const base = quarterWaveExample();
    const cases: { name: string; stack: FilmStack }[] = [
      { name: '零层', stack: makeStack('裸界面', { n0: 1, ns: 4, layers: [] }) },
      {
        name: '层序颠倒',
        stack: stackOf([{ n: 2.5, d: 0.2, id: 'b' }, { n: 1.5, d: 0.1, id: 'a' }]),
      },
      { name: '极薄层', stack: stackOf([{ n: 2, d: 1e-12 }]) },
      {
        name: '改中层的 20 层',
        stack: (() => {
          const layers = Array.from({ length: 20 }, (_, i) => ({
            n: i % 2 === 0 ? 1.5 : 2.5,
            d: i === 10 ? 0.21 : 0.1,
            id: `L${i}`,
          }));
          return stackOf(layers, 1, 1.5);
        })(),
      },
    ];

    for (const c of cases) {
      const proj: FilmProject = structuredClone(base);
      proj.stackA = c.stack;
      const evA = evaluateSpectrumSequential(proj.stackA, proj.grid, proj.target);
      const evB = evaluateSpectrumSequential(proj.stackB, proj.grid, proj.target);
      const bundle = buildFilmExport(proj, evA, evB, null, null, [], NOW);
      const text = JSON.stringify(bundle);
      const parsed = parseFilmExport(text);
      const report = recomputeFilmExport(parsed);
      expect(report.ok, `${c.name} 重算不一致：${JSON.stringify(report.mismatches.slice(0, 3))}`).toBe(true);
      expect(report.pointCount).toBe(evA.points.length + evB.points.length);
    }
  });

  it('导出包含定义、目标与逐点复数结果（逐层矩阵与总矩阵 A/B/C/D）', () => {
    const proj = quarterWaveExample();
    const evA = evaluateSpectrumSequential(proj.stackA, proj.grid, proj.target);
    const evB = evaluateSpectrumSequential(proj.stackB, proj.grid, proj.target);
    const bundle = buildFilmExport(proj, evA, evB, null, null, [], NOW);
    expect(bundle.format).toBe('thin-film-lab');
    expect(bundle.definition.project.stackA.n0).toBe(1);
    expect(bundle.target.gridSig).toBe(gridSignature(proj.grid));
    const p = bundle.results.A.evaluation[40];
    expect(p.phases[0].matrix.a).toBeDefined();
    expect(p.total).not.toBeNull();
    expect(p.Y).not.toBeNull();
    expect(p.r).not.toBeNull();
    expect(p.t).not.toBeNull();
    expect(bundle.disclaimer).toContain('理想');
  });

  it('含工作量台账的积树导出后，台账随 JSON 留存并可读回', () => {
    const proj = quarterWaveExample();
    const { forest } = evaluateSpectrumWithTree(proj.stackA, proj.grid, proj.target);
    const evB = evaluateSpectrumSequential(proj.stackB, proj.grid, proj.target);
    const mid = proj.stackA.layers[0];
    const changed = structuredClone(proj.stackA);
    changed.layers[0] = { ...mid, d: 0.1 };
    const ev2 = reevaluateAfterLayerChange(forest, changed, proj.target, mid.id, 2, 0.1);
    // 定义必须与结果同层同参数，否则导出的 definition 与 results 自相矛盾
    proj.stackA = changed;
    const bundle = buildFilmExport(proj, ev2, evB, forest.workLedger(), null, [], NOW);
    const parsed = parseFilmExport(JSON.stringify(bundle));
    expect(parsed.results.A.workLedger).not.toBeNull();
    expect(parsed.results.A.workLedger![0].updates).toHaveLength(1);
    expect(recomputeFilmExport(parsed).ok).toBe(true);
  });
});
