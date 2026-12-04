/**
 * 法向入射薄膜设计的数据模型、合法性校验与内容签名。
 *
 * 题面约束（严格执行）：
 * - 仅处理无吸收、无色散的理想实折射率；入射介质 n0、基底 ns、各层 nj 均为正实数；
 * - 膜厚 dj ≥ 0；波长 λ > 0 且与膜厚同单位；
 * - 层按“光从入射介质到基底”的次序排列，传输矩阵按该次序左至右相乘，不可交换；
 * - 不宣称真实镀膜工艺，本模块仅为理想教具。
 */

export interface FilmLayer {
  /** 编辑身份标识：删层与设零厚光谱等效，但 id 不同则编辑身份独立 */
  id: string;
  label: string;
  /** 实折射率 nj，必须为正有限值 */
  n: number;
  /** 厚度 dj ≥ 0；零厚层在光学上为单位矩阵，但仍保留为独立编辑项 */
  d: number;
}

export interface FilmStack {
  id: string;
  name: string;
  /** 入射介质折射率 n0（正实数） */
  n0: number;
  /** 基底折射率 ns（正实数） */
  ns: number;
  /** 膜层：数组顺序即光从入射介质到基底的传播顺序 */
  layers: FilmLayer[];
}

export interface WavelengthGrid {
  /** 网格起点（含），λ > 0 */
  start: number;
  /** 网格终点（含），λ > 0，end ≥ start */
  end: number;
  /** 等间距点数，有限正整数；单点网格允许 start=end */
  points: number;
}

/** 目标反射率区间 [rMin, rMax]，仅当全部网格点的 R 落入才允许确认合格 */
export interface ReflectanceTarget {
  rMin: number;
  rMax: number;
}

export interface FilmProject {
  id: string;
  name: string;
  /** 方案 A / B 两套独立膜系，可在同一张 R/T 图上比较 */
  stackA: FilmStack;
  stackB: FilmStack;
  grid: WavelengthGrid;
  target: ReflectanceTarget;
  createdAt: number;
  updatedAt: number;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

function pushPositiveError(errors: string[], label: string, v: number): void {
  if (!Number.isFinite(v)) {
    errors.push(`${label}必须为有限数值（当前 ${v}）`);
  } else if (!(v > 0)) {
    errors.push(`${label}必须为正（当前 ${v}）`);
  }
}

export function validateStack(stack: FilmStack): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  pushPositiveError(errors, '入射介质折射率 n0', stack.n0);
  pushPositiveError(errors, '基底折射率 ns', stack.ns);
  stack.layers.forEach((l, i) => {
    pushPositiveError(errors, `第 ${i + 1} 层「${l.label}」折射率 nj`, l.n);
    if (!Number.isFinite(l.d) || l.d < 0) {
      errors.push(`第 ${i + 1} 层「${l.label}」厚度必须为非负有限值（当前 ${l.d}）`);
    }
    if (Number.isFinite(l.d) && l.d === 0) {
      warnings.push(`第 ${i + 1} 层「${l.label}」厚度为 0，光学上等于单位矩阵（保留独立编辑身份）`);
    }
  });
  return { ok: errors.length === 0, errors, warnings };
}

export function validateGrid(grid: WavelengthGrid): ValidationResult {
  const errors: string[] = [];
  pushPositiveError(errors, '波长网格起点', grid.start);
  pushPositiveError(errors, '波长网格终点', grid.end);
  if (!Number.isInteger(grid.points) || grid.points < 1) {
    errors.push(`波长网格点数必须为正整数（当前 ${grid.points}）`);
  }
  if (Number.isFinite(grid.start) && Number.isFinite(grid.end) && grid.end < grid.start) {
    errors.push('波长网格终点不得小于起点');
  }
  return { ok: errors.length === 0, errors, warnings: [] };
}

export function validateTarget(target: ReflectanceTarget): ValidationResult {
  const errors: string[] = [];
  if (!Number.isFinite(target.rMin) || !Number.isFinite(target.rMax)) {
    errors.push('目标反射率区间必须为有限数值');
  } else {
    if (target.rMin < 0 || target.rMax < 0) errors.push('目标反射率边界不得为负');
    if (target.rMin > target.rMax) errors.push('目标反射率区间下界不得大于上界');
  }
  return { ok: errors.length === 0, errors, warnings: [] };
}

export function validateProject(p: FilmProject): ValidationResult {
  const va = validateStack(p.stackA);
  const vb = validateStack(p.stackB);
  const vg = validateGrid(p.grid);
  const vt = validateTarget(p.target);
  const errors = [
    ...va.errors.map((s) => `[方案A] ${s}`),
    ...vb.errors.map((s) => `[方案B] ${s}`),
    ...vg.errors,
    ...vt.errors,
  ];
  const warnings = [...va.warnings, ...vb.warnings];
  return { ok: errors.length === 0, errors, warnings };
}

/** 展开有限波长网格（等间距，含两端） */
export function expandGrid(grid: WavelengthGrid): number[] {
  const n = Math.max(1, Math.floor(grid.points));
  if (n === 1) return [grid.start];
  const step = (grid.end - grid.start) / (n - 1);
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = grid.start + step * i;
  return out;
}

let idCounter = 0;
export function newFilmId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeLayer(partial: Partial<FilmLayer> & { n: number; d: number }): FilmLayer {
  return {
    id: partial.id ?? newFilmId('layer'),
    label: partial.label ?? `膜层`,
    n: partial.n,
    d: partial.d,
  };
}

export function makeStack(name: string, partial?: Partial<FilmStack>): FilmStack {
  return {
    id: partial?.id ?? newFilmId('stack'),
    name,
    n0: partial?.n0 ?? 1,
    ns: partial?.ns ?? 1.5,
    layers: partial?.layers ?? [],
  };
}

export function makeProject(name: string, partial?: Partial<FilmProject>): FilmProject {
  const now = Date.now();
  return {
    id: partial?.id ?? newFilmId('proj'),
    name,
    stackA: partial?.stackA ?? makeStack('方案 A'),
    stackB: partial?.stackB ?? makeStack('方案 B'),
    grid: partial?.grid ?? { start: 0.4, end: 0.8, points: 41 },
    target: partial?.target ?? { rMin: 0, rMax: 0.05 },
    createdAt: partial?.createdAt ?? now,
    updatedAt: partial?.updatedAt ?? now,
  };
}

/** 教学示例：n0=1、ns=4、单层 n=2、d=0.0625；λ=0.5 为四分之一光学波长（n·d=λ/4） */
export function quarterWaveExample(): FilmProject {
  const proj = makeProject('四分之一波长增透示例', {
    grid: { start: 0.2, end: 1.0, points: 81 },
    target: { rMin: 0, rMax: 0.01 },
  });
  proj.stackA.name = '方案 A · 单层 n=2 d=0.0625';
  proj.stackA.n0 = 1;
  proj.stackA.ns = 4;
  proj.stackA.layers = [makeLayer({ label: 'L1 n=2', n: 2, d: 0.0625 })];
  proj.stackB.name = '方案 B · 裸界面（无膜）';
  proj.stackB.n0 = 1;
  proj.stackB.ns = 4;
  proj.stackB.layers = [];
  return proj;
}

/**
 * 膜系内容签名：按层顺序参与（与顺序相关，不可交换），数值保留 12 位有效精度。
 * 求值与确认谱都按 (projectId, stackId, signature) 内容寻址；
 * 任何编辑（含重排、零厚/删层互换）都会换签名，旧结果不得替新层序确认。
 */
export function stackSignature(stack: FilmStack): string {
  const payload = JSON.stringify({
    v: 1,
    n0: stack.n0,
    ns: stack.ns,
    // 保留 id 与数组顺序：重排或删层/零厚互换都应产生不同签名
    layers: stack.layers.map((l) => ({ id: l.id, n: l.n, d: l.d })),
  });
  return fnv1aHex(payload);
}

/** 网格签名：换波长网格后旧谱不能复用 */
export function gridSignature(grid: WavelengthGrid): string {
  return fnv1aHex(JSON.stringify({ v: 1, ...grid }));
}

/** 目标签名 */
export function targetSignature(target: ReflectanceTarget): string {
  return fnv1aHex(JSON.stringify({ v: 1, ...target }));
}

/**
 * 合格确认记录：只覆盖生成时的有限波长网格与当时层序；
 * 网格外波长始终未获验证。历史合格谱追加留存，不覆盖新方案的未验证状态。
 */
export interface QualifiedConfirmation {
  id: string;
  projectId: string;
  stackKey: 'A' | 'B';
  stackId: string;
  stackName: string;
  stackSig: string;
  gridSig: string;
  targetSig: string;
  grid: WavelengthGrid;
  target: ReflectanceTarget;
  /** 确认时的层序 token（层 id 序列），用于核对旧矩阵不得替新层序确认 */
  layerOrderToken: string[];
  pointCount: number;
  minR: number;
  maxR: number;
  qualifiedAt: number;
  note: string;
}

function fnv1aHex(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
