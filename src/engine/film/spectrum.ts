/**
 * 谱评估与合格判定。
 *
 * - 对有限波长网格逐点求解（顺序路径或积树路径均可），逐点保留完整复数结果；
 * - 合格纪律（题面）：只有“全部网格点”计算成功且 R 落入目标区间才允许确认合格；
 *   网格外波长一律未获验证，合格结论只覆盖该有限网格；
 * - 任一计算失败点都会阻断合格，绝不截成 0/1 掩盖。
 */
import { ProductTreeForest } from './productTree';
import {
  deriveFromTotal,
  solveWavelength,
  type WavelengthResult,
} from './solver';
import {
  expandGrid,
  gridSignature,
  stackSignature,
  targetSignature,
  validateGrid,
  validateStack,
  validateTarget,
  type FilmProject,
  type FilmStack,
  type ReflectanceTarget,
  type WavelengthGrid,
} from './model';

export interface SpectrumPoint extends WavelengthResult {
  /** 是否满足目标反射率区间（失败点恒为 false） */
  inTarget: boolean;
}

export interface SpectrumEvaluation {
  stackId: string;
  stackName: string;
  stackSig: string;
  gridSig: string;
  targetSig: string;
  wavelengths: number[];
  points: SpectrumPoint[];
  /** 全部点计算成功 */
  allComputed: boolean;
  /** 全部成功点且全部落入目标 */
  qualified: boolean;
  /** 未落入目标（含失败）的波长索引 */
  violatingIndices: number[];
  /** 网格内 R 的峰/谷（仅成功点参与） */
  peak: { wavelength: number; R: number } | null;
  valley: { wavelength: number; R: number } | null;
  /** 本次评估两条路径的总工作量 */
  totalScalarMuls: number;
  totalMatrixMuls: number;
}

function buildEvaluation(
  stack: FilmStack,
  grid: WavelengthGrid,
  target: ReflectanceTarget,
  results: WavelengthResult[],
  wavelengths: number[],
): SpectrumEvaluation {
  const points: SpectrumPoint[] = results.map((r) => ({
    ...r,
    inTarget: r.ok && r.R >= target.rMin && r.R <= target.rMax,
  }));
  const allComputed = points.every((p) => p.ok);
  const violatingIndices: number[] = [];
  let peak: SpectrumEvaluation['peak'] = null;
  let valley: SpectrumEvaluation['valley'] = null;
  points.forEach((p, i) => {
    if (!p.inTarget) violatingIndices.push(i);
    if (p.ok) {
      if (!peak || p.R > peak.R) peak = { wavelength: p.wavelength, R: p.R };
      if (!valley || p.R < valley.R) valley = { wavelength: p.wavelength, R: p.R };
    }
  });
  const totalScalarMuls = points.reduce((s, p) => s + p.scalarMultiplications, 0);
  const totalMatrixMuls = points.reduce((s, p) => s + p.matrixMultiplications, 0);
  return {
    stackId: stack.id,
    stackName: stack.name,
    stackSig: stackSignature(stack),
    gridSig: gridSignature(grid),
    targetSig: targetSignature(target),
    wavelengths,
    points,
    allComputed,
    qualified: allComputed && violatingIndices.length === 0,
    violatingIndices,
    peak,
    valley,
    totalScalarMuls,
    totalMatrixMuls,
  };
}

/** 顺序路径：每个波长独立从 M1 顺序相乘到 Mk（无跨点复用） */
export function evaluateSpectrumSequential(
  stack: FilmStack,
  grid: WavelengthGrid,
  target: ReflectanceTarget,
): SpectrumEvaluation {
  const wavelengths = expandGrid(grid);
  const results = wavelengths.map((wl) => solveWavelength(stack, wl));
  const ev = buildEvaluation(stack, grid, target, results, wavelengths);
  return ev;
}

/**
 * 积树路径：构建有序积树林后取各波长总矩阵，再走与顺序路径完全相同的推导函数。
 * 同时返回森林实例，供后续同序改层增量更新；调用方负责 orderToken 校验。
 */
export function evaluateSpectrumWithTree(
  stack: FilmStack,
  grid: WavelengthGrid,
  target: ReflectanceTarget,
): { evaluation: SpectrumEvaluation; forest: ProductTreeForest } {
  const wavelengths = expandGrid(grid);
  const forest = new ProductTreeForest(stack, wavelengths);
  const results: WavelengthResult[] = wavelengths.map((wl) => {
    const total = forest.totalMatrix(wl);
    const phases = forest.phasesOf(wl);
    const prepare = forest.workLedger().find((w) => w.wavelength === wl)!;
    return deriveFromTotal(
      stack,
      wl,
      phases,
      total,
      {
        matrixMultiplications: prepare.prepareMatrixMuls,
        scalarMultiplications: prepare.prepareScalarMuls,
      },
    );
  });
  const evaluation = buildEvaluation(stack, grid, target, results, wavelengths);
  return { evaluation, forest };
}

/**
 * 同序改层后的增量评估：复用森林未改段，只重算被改叶与祖先。
 * 若层序已变化则抛错——调用方必须改为重新构建森林，不得拿旧矩阵确认新层序。
 */
export function reevaluateAfterLayerChange(
  forest: ProductTreeForest,
  stack: FilmStack,
  target: ReflectanceTarget,
  layerId: string,
  n: number,
  d: number,
): SpectrumEvaluation {
  forest.assertSameOrder(stack);
  forest.updateLayer(layerId, n, d);
  const wavelengths = forest.wavelengths;
  const ledger = new Map(forest.workLedger().map((w) => [w.wavelength, w]));
  const results: WavelengthResult[] = wavelengths.map((wl) => {
    const total = forest.totalMatrix(wl);
    const phases = forest.phasesOf(wl);
    const work = ledger.get(wl)!;
    const last = work.updates[work.updates.length - 1];
    return deriveFromTotal(
      stack,
      wl,
      phases,
      total,
      {
        matrixMultiplications: last?.matrixMuls ?? 0,
        scalarMultiplications: last?.scalarMuls ?? 0,
      },
    );
  });
  return buildEvaluation(stack, { start: wavelengths[0], end: wavelengths[wavelengths.length - 1], points: wavelengths.length }, target, results, wavelengths);
}

/** 项目级前置校验：膜系/网格/目标任一不合法都不允许求值与确认 */
export function checkProjectInputs(project: FilmProject): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const [tag, stack] of [['A', project.stackA], ['B', project.stackB]] as const) {
    const v = validateStack(stack);
    if (!v.ok) errors.push(...v.errors.map((e) => `[方案${tag}] ${e}`));
  }
  const vg = validateGrid(project.grid);
  if (!vg.ok) errors.push(...vg.errors);
  const vt = validateTarget(project.target);
  if (!vt.ok) errors.push(...vt.errors);
  return { ok: errors.length === 0, errors };
}
