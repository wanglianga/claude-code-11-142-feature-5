/**
 * 法向入射薄膜传输矩阵求解器（逐波长，顺序相乘）。
 *
 * 题面公式（层按光从入射介质 n0 到基底 ns 的次序，δj = 2π·nj·dj/λ）：
 *
 *   Mj = [[ cosδj,  i·sinδj/nj ],
 *         [ i·nj·sinδj, cosδj ]]
 *
 *   总矩阵 M = M1·M2·…·Mk（左至右顺序相乘，不可交换）= [[A,B],[C,D]]
 *   Y = (C + D·ns) / (A + B·ns)
 *   r = (n0 - Y) / (n0 + Y)
 *   R = |r|²
 *   t = 2·n0 / (n0·A + n0·ns·B + C + ns·D)
 *   T = (ns/n0)·|t|²
 *
 * 失败处理（题面）：出现非有限值、分母数值异常，或 R/T 为负、|R+T-1| > 1e-8 时
 * 标记该波长计算失败——保留失败状态与原因，绝不截成 0 到 1 掩盖。
 */
import {
  addC,
  c,
  divC,
  identityMatrix,
  isFiniteC,
  isFiniteMatrix,
  mulC,
  mulReal,
  subC,
  type C,
  type CMatrix,
} from './complex';
import type { FilmLayer, FilmStack } from './model';
import { validateStack } from './model';

/** 守恒容差（题面固定 1e-8） */
export const CONSERVATION_TOL = 1e-8;

/** 判定分母“数值异常”：|分母|² 低于该阈值即视为退化 */
export const DENOMINATOR_GUARD = 1e-300;

export interface LayerPhase {
  layerId: string;
  index: number;
  label: string;
  n: number;
  d: number;
  /** 相位厚度 δj = 2π·nj·dj/λ */
  delta: number;
  /** 该层的复传输矩阵 Mj */
  matrix: CMatrix;
}

export interface WavelengthResult {
  wavelength: number;
  ok: boolean;
  /** 失败原因；ok=true 时为 null */
  failure: string | null;
  /** 逐层相位与矩阵（仅输入合法时构建） */
  phases: LayerPhase[];
  /** 总传输矩阵 [[A,B],[C,D]] */
  total: CMatrix | null;
  Y: C | null;
  r: C | null;
  t: C | null;
  R: number;
  T: number;
  /** |R+T-1|；失败时可能为 NaN */
  conservationGap: number;
  /** 本次求值实际执行的复标量乘法计数（工作量记录） */
  scalarMultiplications: number;
  /** 本次求值实际执行的 2×2 复矩阵乘法计数 */
  matrixMultiplications: number;
}

/** 单层传输矩阵 Mj；d=0 时 δ=0，严格返回单位矩阵 */
export function layerMatrix(n: number, d: number, wavelength: number): CMatrix {
  const delta = (2 * Math.PI * n * d) / wavelength;
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);
  return {
    a: c(cosD, 0),
    b: c(0, sinD / n),
    c: c(0, n * sinD),
    d: c(cosD, 0),
  };
}

/**
 * 顺序相乘：M1·M2·…·Mk。
 * 从单位矩阵起按层序左乘（acc = acc·Mj），同时统计矩阵乘法次数；
 * 不做任何交换/重排。零层或全部零厚时结果为单位矩阵。
 */
export function orderedProduct(matrices: CMatrix[]): { total: CMatrix; matrixMuls: number } {
  let total = identityMatrix();
  let matrixMuls = 0;
  for (const m of matrices) {
    total = mulMatrix22(total, m);
    matrixMuls += 1;
  }
  return { total, matrixMuls };
}

/** 局部矩阵乘法包装，便于统一计数与有限性检查 */
function mulMatrix22(x: CMatrix, y: CMatrix): CMatrix {
  return {
    a: addC(mulC(x.a, y.a), mulC(x.b, y.c)),
    b: addC(mulC(x.a, y.b), mulC(x.b, y.d)),
    c: addC(mulC(x.c, y.a), mulC(x.d, y.c)),
    d: addC(mulC(x.c, y.b), mulC(x.d, y.d)),
  };
}

function fail(
  wavelength: number,
  reason: string,
  phases: LayerPhase[],
  total: CMatrix | null,
  counters: { scalarMultiplications: number; matrixMultiplications: number },
): WavelengthResult {
  return {
    wavelength,
    ok: false,
    failure: reason,
    phases,
    total,
    Y: null,
    r: null,
    t: null,
    R: NaN,
    T: NaN,
    conservationGap: NaN,
    scalarMultiplications: counters.scalarMultiplications,
    matrixMultiplications: counters.matrixMultiplications,
  };
}

/**
 * 对单个波长完整求解。stack 合法性由调用方/校验层保证；
 * 本函数仍做运行时有限性与分母守卫，任何异常都转成“计算失败”而不是抛错或截断。
 */
export function solveWavelength(stack: FilmStack, wavelength: number): WavelengthResult {
  const counters = { scalarMultiplications: 0, matrixMultiplications: 0 };
  const validation = validateStack(stack);
  if (!validation.ok) {
    return fail(wavelength, `膜系不合法：${validation.errors.join('；')}`, [], null, counters);
  }
  if (!(Number.isFinite(wavelength) && wavelength > 0)) {
    return fail(wavelength, `波长必须为正有限值（当前 ${wavelength}）`, [], null, counters);
  }

  const { layers } = stack;

  // 1) 构建逐层 δ 与 Mj
  const phases: LayerPhase[] = layers.map((l: FilmLayer, index) => {
    const delta = (2 * Math.PI * l.n * l.d) / wavelength;
    return {
      layerId: l.id,
      index,
      label: l.label,
      n: l.n,
      d: l.d,
      delta,
      matrix: layerMatrix(l.n, l.d, wavelength),
    };
  });

  for (const p of phases) {
    if (!Number.isFinite(p.delta) || !isFiniteMatrix(p.matrix)) {
      return fail(wavelength, `第 ${p.index + 1} 层产生非有限相位或矩阵元素`, phases, null, counters);
    }
  }

  // 2) 总矩阵：严格按层序左至右相乘，不可交换
  const { total, matrixMuls } = orderedProduct(phases.map((p) => p.matrix));
  counters.matrixMultiplications = matrixMuls;
  counters.scalarMultiplications = matrixMuls * 8;
  if (!isFiniteMatrix(total)) {
    return fail(wavelength, '总传输矩阵含非有限元素', phases, total, counters);
  }

  return deriveFromTotal(stack, wavelength, phases, total, counters);
}

/**
 * 给定总传输矩阵 [[A,B],[C,D]] 推导 Y、r、t 与 R/T（步骤 3~6）。
 * 顺序求解与有序积树两条路径共用本函数，因此两种求值方式结果严格一致。
 */
export function deriveFromTotal(
  stack: FilmStack,
  wavelength: number,
  phases: LayerPhase[],
  total: CMatrix,
  counters: { scalarMultiplications: number; matrixMultiplications: number },
): WavelengthResult {
  const { n0, ns } = stack;
  if (!isFiniteMatrix(total)) {
    return fail(wavelength, '总传输矩阵含非有限元素', phases, total, counters);
  }

  // 3) Y = (C + D·ns)/(A + B·ns)
  const yNumerator = addC(total.c, mulReal(total.d, ns));
  const yDenominator = addC(total.a, mulReal(total.b, ns));
  if (!isFiniteC(yNumerator) || !isFiniteC(yDenominator)) {
    return fail(wavelength, 'Y 的分子或分母非有限', phases, total, counters);
  }
  if (abs2Guard(yDenominator) < DENOMINATOR_GUARD) {
    return fail(wavelength, 'Y 的分母 (A+B·ns) 数值退化', phases, total, counters);
  }
  const Y = divC(yNumerator, yDenominator);
  if (!isFiniteC(Y)) {
    return fail(wavelength, 'Y 计算得到非有限值', phases, total, counters);
  }

  // 4) r = (n0 - Y)/(n0 + Y)
  const n0c = c(n0, 0);
  const rDen = addC(n0c, Y);
  if (abs2Guard(rDen) < DENOMINATOR_GUARD) {
    return fail(wavelength, 'r 的分母 (n0+Y) 数值退化', phases, total, counters);
  }
  const r = divC(subC(n0c, Y), rDen);
  if (!isFiniteC(r)) {
    return fail(wavelength, 'r 计算得到非有限值', phases, total, counters);
  }

  // 5) t = 2n0 / (n0·A + n0·ns·B + C + ns·D)
  const tDen = addC(
    addC(mulReal(total.a, n0), mulReal(total.b, n0 * ns)),
    addC(total.c, mulReal(total.d, ns)),
  );
  if (!isFiniteC(tDen) || abs2Guard(tDen) < DENOMINATOR_GUARD) {
    return fail(wavelength, 't 的分母非有限或数值退化', phases, total, counters);
  }
  const t = divC(c(2 * n0, 0), tDen);
  if (!isFiniteC(t)) {
    return fail(wavelength, 't 计算得到非有限值', phases, total, counters);
  }

  // 6) R = |r|²，T = (ns/n0)·|t|²
  const R = abs2Guard(r);
  const T = (ns / n0) * abs2Guard(t);
  if (!Number.isFinite(R) || !Number.isFinite(T) || R < 0 || T < 0) {
    return fail(wavelength, 'R/T 出现非有限或负值', phases, total, counters);
  }

  const gap = Math.abs(R + T - 1);
  if (gap > CONSERVATION_TOL) {
    return fail(
      wavelength,
      `能量守恒越容差：|R+T-1|=${gap.toExponential(3)} > ${CONSERVATION_TOL}`,
      phases,
      total,
      counters,
    );
  }

  return {
    wavelength,
    ok: true,
    failure: null,
    phases,
    total,
    Y,
    r,
    t,
    R,
    T,
    conservationGap: gap,
    scalarMultiplications: counters.scalarMultiplications,
    matrixMultiplications: counters.matrixMultiplications,
  };
}

/** |z|²，单独包装以便失败路径统计与替换 */
function abs2Guard(z: C): number {
  const v = z.re * z.re + z.im * z.im;
  return v;
}
