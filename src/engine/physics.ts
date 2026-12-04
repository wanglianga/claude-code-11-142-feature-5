/**
 * 界面物理：未偏振平均的标量菲涅尔近似（题面指定公式）。
 *
 * 给定入射单位方向 d、朝向入射介质的法向 n（c = -d·n ≥ 0）：
 *   η = n入 / n出
 *   k = 1 - η²(1 - c²)
 *   k < 0           → 全反射，R = 1
 *   否则透射方向     ηd + (ηc - √k)n，反射方向 d - 2(d·n)n
 *   ct = √k
 *   Rs = ((n入·c - n出·ct)/(n入·c + n出·ct))²
 *   Rp = ((n出·c - n入·ct)/(n出·c + n入·ct))²
 *   R = (Rs + Rp)/2，T = 1 - R
 * 不跟踪分光后的偏振变化；忽略相干与吸收，分支功率直接相加。
 */
import type { Vec2 } from './math';
import { EPS, dot, normalize } from './math';

export interface FresnelResult {
  tir: boolean;
  c: number;
  eta: number;
  k: number;
  ct: number | null;
  rs: number | null;
  rp: number | null;
  r: number;
  t: number;
  reflectedDir: Vec2;
  transmittedDir: Vec2 | null;
}

export function fresnelSplit(d: Vec2, n: Vec2, nIn: number, nOut: number): FresnelResult {
  const c = -dot(d.x, d.y, n.x, n.y);
  if (c < -EPS) {
    throw new Error(`法向未朝向入射介质：c=${c}`);
  }
  const cc = Math.max(0, c);
  const eta = nIn / nOut;
  const k = 1 - eta * eta * (1 - cc * cc);

  // 反射方向与介质无关
  const reflectedDir = normalize(
    d.x - 2 * dot(d.x, d.y, n.x, n.y) * n.x,
    d.y - 2 * dot(d.x, d.y, n.x, n.y) * n.y,
  );
  if (!reflectedDir) throw new Error('反射方向归一化失败');

  if (k < 0) {
    // 全反射
    return {
      tir: true,
      c: cc,
      eta,
      k,
      ct: null,
      rs: null,
      rp: null,
      r: 1,
      t: 0,
      reflectedDir,
      transmittedDir: null,
    };
  }

  const ct = Math.sqrt(Math.max(0, k));
  const denomS = nIn * cc + nOut * ct;
  const denomP = nOut * cc + nIn * ct;
  // 分母为 0 仅在 c=ct=0 的退化情形；此时临界掠射，按 R=1 处理
  const rs = denomS > EPS ? ((nIn * cc - nOut * ct) / denomS) ** 2 : 1;
  const rp = denomP > EPS ? ((nOut * cc - nIn * ct) / denomP) ** 2 : 1;
  let r = (rs + rp) / 2;
  // 数值兜底，保证 R+T 恒为 1
  r = Math.min(1, Math.max(0, r));
  const t = 1 - r;

  const transmittedDir = normalize(
    eta * d.x + (eta * cc - ct) * n.x,
    eta * d.y + (eta * cc - ct) * n.y,
  );
  if (!transmittedDir) throw new Error('透射方向归一化失败');

  return { tir: false, c: cc, eta, k, ct, rs, rp, r, t, reflectedDir, transmittedDir };
}

/** 理想镜全反射：取朝向入射侧的法向 */
export function mirrorReflect(d: Vec2, segA: Vec2, segB: Vec2): Vec2 {
  const sx = segB.x - segA.x;
  const sy = segB.y - segA.y;
  const len = Math.hypot(sx, sy);
  if (len <= EPS) throw new Error('镜长度为 0，无法确定法向');
  let nx = -sy / len;
  let ny = sx / len;
  // 保证 n 朝向入射介质：-d·n ≥ 0
  if (-dot(d.x, d.y, nx, ny) < 0) {
    nx = -nx;
    ny = -ny;
  }
  const out = normalize(
    d.x - 2 * dot(d.x, d.y, nx, ny) * nx,
    d.y - 2 * dot(d.x, d.y, nx, ny) * ny,
  );
  if (!out) throw new Error('镜反射方向归一化失败');
  return out;
}

export const AIR_IOR = 1;
