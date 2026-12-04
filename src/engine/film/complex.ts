/**
 * 复数与 2×2 复矩阵基础运算（薄膜传输矩阵专用）。
 *
 * 全部为纯函数、无 DOM 依赖；任何运算出现 NaN/Infinity 都如实保留，
 * 由求解层（solver.ts）统一判定“计算失败”，绝不截成 0 或 1 掩盖。
 */

export interface C {
  re: number;
  im: number;
}

/** 2×2 复矩阵 [[a,b],[c,d]]；总传输矩阵的四个分量即题面 A/B/C/D */
export interface CMatrix {
  a: C;
  b: C;
  c: C;
  d: C;
}

export function c(re: number, im = 0): C {
  return { re, im };
}

export const ZERO: C = { re: 0, im: 0 };
export const ONE: C = { re: 1, im: 0 };
export const I: C = { re: 0, im: 1 };

export function isFiniteC(x: C): boolean {
  return Number.isFinite(x.re) && Number.isFinite(x.im);
}

export function isFiniteMatrix(m: CMatrix): boolean {
  return isFiniteC(m.a) && isFiniteC(m.b) && isFiniteC(m.c) && isFiniteC(m.d);
}

export function addC(x: C, y: C): C {
  return { re: x.re + y.re, im: x.im + y.im };
}

export function subC(x: C, y: C): C {
  return { re: x.re - y.re, im: x.im - y.im };
}

export function negC(x: C): C {
  return { re: -x.re, im: -x.im };
}

/** (a+ib)(c+id) = (ac-bd) + i(ad+bc) */
export function mulC(x: C, y: C): C {
  return {
    re: x.re * y.re - x.im * y.im,
    im: x.re * y.im + x.im * y.re,
  };
}

/** 复数乘实数 */
export function mulReal(x: C, k: number): C {
  return { re: x.re * k, im: x.im * k };
}

/** (a+ib)/(c+id) = ((ac+bd) + i(bc-ad)) / (c²+d²)；调用方负责检查分母 */
export function divC(x: C, y: C): C {
  const den = y.re * y.re + y.im * y.im;
  return {
    re: (x.re * y.re + x.im * y.im) / den,
    im: (x.im * y.re - x.re * y.im) / den,
  };
}

export function abs2(x: C): number {
  return x.re * x.re + x.im * x.im;
}

export function absC(x: C): number {
  return Math.hypot(x.re, x.im);
}

export function identityMatrix(): CMatrix {
  return { a: { ...ONE }, b: { ...ZERO }, c: { ...ZERO }, d: { ...ONE } };
}

/**
 * 复矩阵乘法 X·Y（不可交换：顺序由调用方保证）。
 * 一次 2×2 复矩阵乘法固定包含 8 次复标量乘法与 4 次复加法，
 * 工作量统计据此换算标量复乘次数。
 */
export function matMul(x: CMatrix, y: CMatrix): CMatrix {
  return {
    a: addC(mulC(x.a, y.a), mulC(x.b, y.c)),
    b: addC(mulC(x.a, y.b), mulC(x.b, y.d)),
    c: addC(mulC(x.c, y.a), mulC(x.d, y.c)),
    d: addC(mulC(x.c, y.b), mulC(x.d, y.d)),
  };
}

/** 一次 2×2 复矩阵乘法所含的复标量乘法次数 */
export const SCALAR_MULTS_PER_MATRIX_MUL = 8;
