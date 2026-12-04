/** 薄膜模式专用格式化：复数、矩阵元素与工作量 */
import type { C } from '../../engine/film/complex';

export function fmtReal(v: number | null | undefined, digits = 6): string {
  if (v === null || v === undefined) return '—';
  if (Number.isNaN(v)) return 'NaN（计算失败）';
  const av = Math.abs(v);
  if (v !== 0 && (av < 1e-4 || av >= 1e6)) return v.toExponential(4);
  return v.toFixed(digits);
}

export function fmtC(z: C | null | undefined, digits = 5): string {
  if (!z) return '—';
  const re = fmtReal(z.re, digits);
  const sign = z.im >= 0 ? '+' : '−';
  return `${re} ${sign} ${fmtReal(Math.abs(z.im), digits)}i`;
}

export function fmtCShort(z: C | null | undefined): string {
  if (!z) return '—';
  return `(${z.re.toExponential(3)}, ${z.im.toExponential(3)}i)`;
}
