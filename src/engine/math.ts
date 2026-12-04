/**
 * 全局常量与基础数值工具。
 * 统一距离容差 1e-8（题面要求），功率守恒容差同样为 1e-8。
 */
export const EPS = 1e-8;

/** 浮点近似相等（绝对容差，几何距离量纲） */
export function approxEqual(a: number, b: number, eps = EPS): boolean {
  return Math.abs(a - b) <= eps;
}

/** 严格大于 0（超出容差才算正距离） */
export function isPositiveDistance(d: number): boolean {
  return d > EPS;
}

/** 功率是否仍可入队：零功率支路不再排队 */
export function isLivePower(p: number): boolean {
  return p > EPS;
}

/** 归一化向量；零向量返回 null（交未定等情形由调用方处理） */
export function normalize(x: number, y: number): { x: number; y: number } | null {
  const len = Math.hypot(x, y);
  if (len <= EPS) return null;
  return { x: x / len, y: y / len };
}

export function dot(ax: number, ay: number, bx: number, by: number): number {
  return ax * bx + ay * by;
}

export interface Vec2 {
  x: number;
  y: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
