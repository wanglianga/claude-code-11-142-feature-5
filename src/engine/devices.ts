/**
 * 装置（虚构教具）数据模型与合法性校验。
 *
 * 题面约束：
 * - 玻璃闭矩形互不接触或相交；
 * - 镜与屏不穿玻璃；
 * - 发射点不在界面上（允许在玻璃块内部，见“块内发射”场景）；
 * - 玻璃实折射率 > 1，空气折射率 = 1；
 * - 视野边界由用户固定且包住全部器件。
 */
import type { Vec2 } from './math';
import { EPS } from './math';
import { pointInRectInterior, pointOnRectBoundary, segmentIntersectsRect, segLen } from './geometry';

export type DeviceKind = 'mirror' | 'glass' | 'emitter' | 'screen';
export type SchedulePolicy = 'dfs' | 'power' | 'bfs';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface BaseDevice {
  id: string;
  label: string;
}

/** 线段型器件：理想镜 / 吸收探测屏 */
export interface SegmentDevice extends BaseDevice {
  kind: 'mirror' | 'screen';
  a: Vec2;
  b: Vec2;
}

/** 矩形玻璃块（x,y 为数学坐标下的左下角，w,h 恒正） */
export interface GlassDevice extends BaseDevice {
  kind: 'glass';
  rect: Rect;
  ior: number;
}

/** 发射器：单位功率 1，方向以角度（度，数学坐标逆时针）存储 */
export interface EmitterDevice extends BaseDevice {
  kind: 'emitter';
  origin: Vec2;
  angleDeg: number;
}

export type Device = SegmentDevice | GlassDevice | EmitterDevice;

export interface Scene {
  id: string;
  name: string;
  /** 有限装置视野（闭矩形），须包住全部器件 */
  viewport: Rect;
  devices: Device[];
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export function emitterDirection(em: EmitterDevice): Vec2 {
  const r = (em.angleDeg * Math.PI) / 180;
  return { x: Math.cos(r), y: Math.sin(r) };
}

export function getEmitter(scene: Scene): EmitterDevice | undefined {
  return scene.devices.find((d): d is EmitterDevice => d.kind === 'emitter');
}

export function getDevice(scene: Scene, id: string): Device | undefined {
  return scene.devices.find((d) => d.id === id);
}

function rectsTouchOrOverlap(r1: Rect, r2: Rect): boolean {
  // 闭矩形：任意触碰（共边/共点）也算接触
  const noGap =
    r1.x <= r2.x + r2.w + EPS &&
    r2.x <= r1.x + r1.w + EPS &&
    r1.y <= r2.y + r2.h + EPS &&
    r2.y <= r1.y + r1.h + EPS;
  if (!noGap) return false;
  const overlapW = Math.min(r1.x + r1.w, r2.x + r2.w) - Math.max(r1.x, r2.x);
  const overlapH = Math.min(r1.y + r1.h, r2.y + r2.h) - Math.max(r1.y, r2.y);
  // 两个方向都有正重叠才是真相交；仅一个方向为 0 距离时由 noGap 的容差判定为接触
  return overlapW >= -EPS && overlapH >= -EPS;
}

function pointInsideViewport(p: Vec2, vp: Rect): boolean {
  return (
    p.x >= vp.x - EPS &&
    p.x <= vp.x + vp.w + EPS &&
    p.y >= vp.y - EPS &&
    p.y <= vp.y + vp.h + EPS
  );
}

function rectInsideViewport(r: Rect, vp: Rect): boolean {
  return pointInsideViewport({ x: r.x, y: r.y }, vp) &&
    pointInsideViewport({ x: r.x + r.w, y: r.y + r.h }, vp);
}

/** 全量校验，返回错误（阻断追迹）与警告（可继续） */
export function validateScene(scene: Scene): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { viewport, devices } = scene;

  if (!(viewport.w > EPS) || !(viewport.h > EPS)) {
    errors.push('视野矩形宽高必须为正');
  }

  const glasses = devices.filter((d): d is GlassDevice => d.kind === 'glass');
  const segments = devices.filter((d): d is SegmentDevice => d.kind === 'mirror' || d.kind === 'screen');
  const emitters = devices.filter((d): d is EmitterDevice => d.kind === 'emitter');

  if (emitters.length !== 1) {
    errors.push(`装置必须恰好包含 1 个发射器（当前 ${emitters.length} 个）`);
  }

  for (const g of glasses) {
    if (!(g.rect.w > EPS) || !(g.rect.h > EPS)) {
      errors.push(`玻璃块「${g.label}」宽高必须为正`);
    }
    if (!(g.ior > 1)) {
      errors.push(`玻璃块「${g.label}」折射率必须为实数且 > 1（当前 ${g.ior}）`);
    }
    if (!rectInsideViewport(g.rect, viewport)) {
      errors.push(`玻璃块「${g.label}」超出视野边界`);
    }
  }

  // 玻璃闭矩形互不接触或相交
  for (let i = 0; i < glasses.length; i++) {
    for (let j = i + 1; j < glasses.length; j++) {
      if (rectsTouchOrOverlap(glasses[i].rect, glasses[j].rect)) {
        errors.push(`玻璃块「${glasses[i].label}」与「${glasses[j].label}」接触或相交`);
      }
    }
  }

  for (const s of segments) {
    if (segLen(s.a, s.b) <= EPS) {
      errors.push(`${s.kind === 'mirror' ? '镜' : '探测屏'}「${s.label}」长度为 0`);
    }
    if (!pointInsideViewport(s.a, viewport) || !pointInsideViewport(s.b, viewport)) {
      errors.push(`${s.kind === 'mirror' ? '镜' : '探测屏'}「${s.label}」超出视野边界`);
    }
    for (const g of glasses) {
      if (segmentIntersectsRect(s.a, s.b, g.rect)) {
        errors.push(
          `${s.kind === 'mirror' ? '镜' : '探测屏'}「${s.label}」穿过玻璃块「${g.label}」`,
        );
      }
    }
  }

  // 镜/屏 之间若交叉，光线到达交叉点时会作为“同刻多界面”未解决，给出警告
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i];
      const b = segments[j];
      if (segmentsCross(a.a, a.b, b.a, b.b)) {
        warnings.push(`线段「${a.label}」与「${b.label}」交叉，命中该点的支路将列为未解决`);
      }
    }
  }

  for (const em of emitters) {
    if (!pointInsideViewport(em.origin, viewport)) {
      errors.push(`发射器「${em.label}」超出视野边界`);
    }
    for (const g of glasses) {
      if (pointOnRectBoundary(em.origin, g.rect)) {
        errors.push(`发射器「${em.label}」位于玻璃块「${g.label}」界面上`);
      }
    }
    if (!Number.isFinite(em.angleDeg)) {
      errors.push(`发射器「${em.label}」方向角非法`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

function segmentsCross(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2): boolean {
  const d1 = cross(p2.x - p1.x, p2.y - p1.y, p3.x - p1.x, p3.y - p1.y);
  const d2 = cross(p2.x - p1.x, p2.y - p1.y, p4.x - p1.x, p4.y - p1.y);
  const d3 = cross(p4.x - p3.x, p4.y - p3.y, p1.x - p3.x, p1.y - p3.y);
  const d4 = cross(p4.x - p3.x, p4.y - p3.y, p2.x - p3.x, p2.y - p3.y);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
    ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** 发射器所在介质：在某个玻璃块严格内部则返回该块，否则为空气 */
export function mediumAtPoint(p: Vec2, glasses: GlassDevice[]): GlassDevice | null {
  for (const g of glasses) {
    if (pointInRectInterior(p, g.rect)) return g;
  }
  return null;
}

/**
 * 装置内容签名：实验按 (sceneId, signature) 内容寻址。
 * 装置一旦变化（含撤销到不同内容），旧分光树即标为旧实验，新计算不会拼入旧子支。
 */
export function sceneSignature(scene: Scene): string {
  const payload = JSON.stringify({
    v: 1,
    viewport: round4(scene.viewport),
    devices: scene.devices
      .map((d) => JSON.stringify(d))
      .sort()
      .map((s) => round4Json(s)),
  });
  return fnv1aHex(payload);
}

function round4(v: unknown): unknown {
  if (typeof v === 'number') return Math.round(v * 1e4) / 1e4;
  if (Array.isArray(v)) return v.map(round4);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = round4(val);
    return out;
  }
  return v;
}

function round4Json(s: string): string {
  return s.replace(/-?\d+\.\d+/g, (m) => String(Math.round(Number(m) * 1e4) / 1e4));
}

function fnv1aHex(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    // FNV-1a 32 位
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function newId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}
