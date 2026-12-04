/** 数值与文本格式化 */
export function fmtPower(v: number | null | undefined, digits = 6): string {
  if (v === null || v === undefined) return '—';
  if (v === 0) return '0';
  const av = Math.abs(v);
  if (av !== 0 && (av < 1e-4 || av >= 1e6)) return v.toExponential(3);
  return v.toFixed(digits);
}

export function fmtVec(v: { x: number; y: number } | null | undefined): string {
  if (!v) return '—';
  return `(${v.x.toFixed(4)}, ${v.y.toFixed(4)})`;
}

export function fmtPct(v: number): string {
  return `${(v * 100).toFixed(4)}%`;
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
