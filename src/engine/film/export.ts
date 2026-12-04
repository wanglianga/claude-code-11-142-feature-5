/**
 * 薄膜设计的导出 / 导入与独立读回重算。
 *
 * 导出 JSON 分三部分留存（题面）：
 * 1. definition：材料/层定义（n0、ns、各层 nj/dj 与层序、编辑 id）；
 * 2. target：波长网格与目标反射率区间；
 * 3. results：逐波长的完整复数结果（逐层 δ/Mj、总矩阵 A/B/C/D、Y/r/t、R/T、失败原因）
 *    以及每个波长“初次准备 + 每次改层”的工作量台账。
 *
 * 读回时仅凭 definition+target 从零重算，与导出的逐点复数结果逐点比对，
 * 验证结果可独立复现；任何点不一致或失败状态不符都判读回失败。
 */
import type { C, CMatrix } from './complex';
import {
  gridSignature,
  stackSignature,
  targetSignature,
  validateProject,
  type FilmProject,
  type FilmStack,
  type QualifiedConfirmation,
} from './model';
import { evaluateSpectrumSequential, type SpectrumEvaluation } from './spectrum';
import type { WavelengthTreeWork } from './productTree';
import { CONSERVATION_TOL } from './solver';

export interface CJson {
  re: number;
  im: number;
}

export interface CMatrixJson {
  a: CJson;
  b: CJson;
  c: CJson;
  d: CJson;
}

export interface LayerPhaseJson {
  layerId: string;
  index: number;
  label: string;
  n: number;
  d: number;
  delta: number;
  matrix: CMatrixJson;
}

export interface PointResultJson {
  wavelength: number;
  ok: boolean;
  failure: string | null;
  phases: LayerPhaseJson[];
  total: CMatrixJson | null;
  Y: CJson | null;
  r: CJson | null;
  t: CJson | null;
  R: number;
  T: number;
  conservationGap: number;
  scalarMultiplications: number;
  matrixMultiplications: number;
  inTarget: boolean;
}

export interface StackExport {
  stack: FilmStack;
  stackSig: string;
  evaluation: PointResultJson[];
  workLedger: WavelengthTreeWork[] | null;
}

export interface FilmExportBundle {
  format: 'thin-film-lab';
  exportVersion: 1;
  exportedAt: number;
  definition: {
    project: FilmProject;
  };
  target: {
    grid: FilmProject['grid'];
    target: FilmProject['target'];
    gridSig: string;
    targetSig: string;
  };
  results: {
    A: StackExport;
    B: StackExport;
  };
  qualified: QualifiedConfirmation[];
  /** 本教具为理想模型声明，不代表真实镀膜工艺 */
  disclaimer: string;
}

const DISCLAIMER =
  '理想法向入射薄膜模型：无吸收、无色散的实折射率，仅作教学计算，不代表真实镀膜工艺。';

function cToJson(z: C | null): CJson | null {
  return z === null ? null : { re: z.re, im: z.im };
}

function mToJson(m: CMatrix | null): CMatrixJson | null {
  return m === null ? null : { a: cToJson(m.a)!, b: cToJson(m.b)!, c: cToJson(m.c)!, d: cToJson(m.d)! };
}

export function buildFilmExport(
  project: FilmProject,
  evalA: SpectrumEvaluation,
  evalB: SpectrumEvaluation,
  workA: WavelengthTreeWork[] | null,
  workB: WavelengthTreeWork[] | null,
  qualified: QualifiedConfirmation[],
  now: number,
): FilmExportBundle {
  const toPoints = (ev: SpectrumEvaluation): PointResultJson[] =>
    ev.points.map((p) => ({
      wavelength: p.wavelength,
      ok: p.ok,
      failure: p.failure,
      phases: p.phases.map((ph) => ({ ...ph, matrix: mToJson(ph.matrix)! })),
      total: mToJson(p.total),
      Y: cToJson(p.Y),
      r: cToJson(p.r),
      t: cToJson(p.t),
      R: p.R,
      T: p.T,
      conservationGap: p.conservationGap,
      scalarMultiplications: p.scalarMultiplications,
      matrixMultiplications: p.matrixMultiplications,
      inTarget: p.inTarget,
    }));

  return {
    format: 'thin-film-lab',
    exportVersion: 1,
    exportedAt: now,
    definition: { project: structuredClone(project) },
    target: {
      grid: structuredClone(project.grid),
      target: structuredClone(project.target),
      gridSig: gridSignature(project.grid),
      targetSig: targetSignature(project.target),
    },
    results: {
      A: {
        stack: structuredClone(project.stackA),
        stackSig: stackSignature(project.stackA),
        evaluation: toPoints(evalA),
        workLedger: workA ? structuredClone(workA) : null,
      },
      B: {
        stack: structuredClone(project.stackB),
        stackSig: stackSignature(project.stackB),
        evaluation: toPoints(evalB),
        workLedger: workB ? structuredClone(workB) : null,
      },
    },
    qualified: structuredClone(qualified),
    disclaimer: DISCLAIMER,
  };
}

export function parseFilmExport(text: string): FilmExportBundle {
  const data = JSON.parse(text) as FilmExportBundle;
  if (data.format !== 'thin-film-lab' || data.exportVersion !== 1) {
    throw new Error('薄膜文件格式或版本不被支持');
  }
  const v = validateProject(data.definition.project);
  if (!v.ok) throw new Error(`导入薄膜项目不合法：${v.errors.join('；')}`);
  return data;
}

export interface RecomputeMismatch {
  stackKey: 'A' | 'B';
  wavelength: number;
  field: string;
  exported: number;
  recomputed: number;
}

export interface RecomputeReport {
  ok: boolean;
  mismatches: RecomputeMismatch[];
  pointCount: number;
  failedPoints: { stackKey: 'A' | 'B'; wavelength: number; failure: string }[];
}

const CMP_TOL = 1e-10;

function cmpNum(
  out: RecomputeMismatch[],
  stackKey: 'A' | 'B',
  wavelength: number,
  field: string,
  exported: number,
  recomputed: number,
): void {
  const bothNaN = Number.isNaN(exported) && Number.isNaN(recomputed);
  if (!bothNaN && Math.abs(exported - recomputed) > CMP_TOL) {
    out.push({ stackKey, wavelength, field, exported, recomputed });
  }
}

function cmpC(
  out: RecomputeMismatch[],
  stackKey: 'A' | 'B',
  wavelength: number,
  field: string,
  exported: CJson | null,
  recomputed: C | null,
): void {
  if (exported === null || recomputed === null) {
    if (exported !== null || recomputed !== null) {
      out.push({ stackKey, wavelength, field, exported: NaN, recomputed: NaN });
    }
    return;
  }
  cmpNum(out, stackKey, wavelength, `${field}.re`, exported.re, recomputed.re);
  cmpNum(out, stackKey, wavelength, `${field}.im`, exported.im, recomputed.im);
}

/**
 * 独立读回重算：只用导出文件中的膜系定义与网格重新顺序求解，
 * 与导出的逐点复数结果比对（R/T/守恒差/Y/r/t/总矩阵/失败状态）。
 */
export function recomputeFilmExport(bundle: FilmExportBundle): RecomputeReport {
  const project = bundle.definition.project;
  const mismatches: RecomputeMismatch[] = [];
  const failedPoints: RecomputeReport['failedPoints'] = [];
  let pointCount = 0;

  (['A', 'B'] as const).forEach((key) => {
    const stack: FilmStack = key === 'A' ? project.stackA : project.stackB;
    const exported = bundle.results[key].evaluation;
    const fresh = evaluateSpectrumSequential(stack, project.grid, project.target);
    if (fresh.points.length !== exported.length) {
      mismatches.push({
        stackKey: key,
        wavelength: NaN,
        field: 'pointCount',
        exported: exported.length,
        recomputed: fresh.points.length,
      });
    }
    exported.forEach((ep, i) => {
      pointCount += 1;
      const rp = fresh.points[i];
      if (!rp) return;
      if (ep.ok !== rp.ok) {
        mismatches.push({ stackKey: key, wavelength: ep.wavelength, field: 'ok', exported: ep.ok ? 1 : 0, recomputed: rp.ok ? 1 : 0 });
      }
      if (!rp.ok) {
        failedPoints.push({ stackKey: key, wavelength: ep.wavelength, failure: rp.failure ?? '未知失败' });
        return;
      }
      cmpNum(mismatches, key, ep.wavelength, 'R', ep.R, rp.R);
      cmpNum(mismatches, key, ep.wavelength, 'T', ep.T, rp.T);
      cmpNum(mismatches, key, ep.wavelength, 'gap', ep.conservationGap, rp.conservationGap);
      cmpC(mismatches, key, ep.wavelength, 'Y', ep.Y, rp.Y);
      cmpC(mismatches, key, ep.wavelength, 'r', ep.r, rp.r);
      cmpC(mismatches, key, ep.wavelength, 't', ep.t, rp.t);
      if (ep.total && rp.total) {
        cmpC(mismatches, key, ep.wavelength, 'A', ep.total.a, rp.total.a);
        cmpC(mismatches, key, ep.wavelength, 'B', ep.total.b, rp.total.b);
        cmpC(mismatches, key, ep.wavelength, 'C', ep.total.c, rp.total.c);
        cmpC(mismatches, key, ep.wavelength, 'D', ep.total.d, rp.total.d);
      }
      // 守恒容差是题面硬约束，读回也必须满足
      if (Math.abs(rp.R + rp.T - 1) > CONSERVATION_TOL) {
        mismatches.push({ stackKey: key, wavelength: ep.wavelength, field: 'conservation', exported: 0, recomputed: rp.R + rp.T });
      }
    });
  });

  return { ok: mismatches.length === 0, mismatches, pointCount, failedPoints };
}
