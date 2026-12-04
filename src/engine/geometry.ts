/**
 * 二维几何：射线（点 + 单位方向，P(t)=O+t·d）与线段、矩形边界、视野边界的求交。
 * 所有求交只做“最近正距离”判定，零距离自交由 tracer 按来源面排除。
 */
import type { Vec2 } from './math';
import { EPS } from './math';
import type { Rect } from './devices';

export function segLen(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

export interface RaySegHit {
  t: number;
  point: Vec2;
  /** 命中线段端点（同刻端点情形，需暂停为未解决） */
  atEndpoint: boolean;
}

/** 射线与线段求交；平行不共线返回 null；共线时返回线段上最近的正距离点 */
export function raySegment(
  o: Vec2,
  d: Vec2,
  a: Vec2,
  b: Vec2,
): RaySegHit | null {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const denom = cross(d.x, d.y, vx, vy);
  if (Math.abs(denom) <= EPS) {
    // 平行：检查是否共线（a 相对起点的横向偏移为 0）
    const wx = a.x - o.x;
    const wy = a.y - o.y;
    if (Math.abs(cross(wx, wy, d.x, d.y)) > EPS) return null;
    // 共线：把两端点投影到射线参数 t，取与 t≥0 重叠区间的最近点
    const ta = wx * d.x + wy * d.y;
    const tb = (b.x - o.x) * d.x + (b.y - o.y) * d.y;
    const tlo = Math.min(ta, tb);
    const thi = Math.max(ta, tb);
    const t0 = Math.max(tlo, 0);
    if (t0 > thi + EPS) return null;
    const tt = Math.max(0, t0);
    return {
      t: tt,
      point: { x: o.x + d.x * tt, y: o.y + d.y * tt },
      atEndpoint: Math.abs(tt - tlo) <= EPS || Math.abs(tt - thi) <= EPS,
    };
  }
  const wx = a.x - o.x;
  const wy = a.y - o.y;
  const t = cross(wx, wy, vx, vy) / denom;
  const s = cross(wx, wy, d.x, d.y) / denom;
  if (t < -EPS) return null;
  if (s < -EPS || s > 1 + EPS) return null;
  const atEndpoint = s <= EPS || s >= 1 - EPS;
  return {
    t: Math.max(0, t),
    point: { x: o.x + d.x * Math.max(0, t), y: o.y + d.y * Math.max(0, t) },
    atEndpoint,
  };
}

export interface RayEdgeHit {
  t: number;
  point: Vec2;
  /** 矩形外法线（固定指向矩形外侧） */
  outwardNormal: Vec2;
  edgeIndex: number;
}

export interface RectEdge {
  a: Vec2;
  b: Vec2;
  outward: Vec2;
}

export function rectEdges(r: Rect): RectEdge[] {
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.w;
  const y1 = r.y + r.h;
  return [
    { a: { x: x0, y: y0 }, b: { x: x1, y: y0 }, outward: { x: 0, y: -1 } }, // 下
    { a: { x: x1, y: y0 }, b: { x: x1, y: y1 }, outward: { x: 1, y: 0 } }, // 右
    { a: { x: x1, y: y1 }, b: { x: x0, y: y1 }, outward: { x: 0, y: 1 } }, // 上
    { a: { x: x0, y: y1 }, b: { x: x0, y: y0 }, outward: { x: -1, y: 0 } }, // 左
  ];
}

/** 射线与矩形四条边的全部正距离交点（角点会在两条边上各出现一次） */
export function rayRectEdges(o: Vec2, d: Vec2, r: Rect): RayEdgeHit[] {
  const hits: RayEdgeHit[] = [];
  rectEdges(r).forEach((e, i) => {
    const h = raySegment(o, d, e.a, e.b);
    if (h) {
      hits.push({ t: h.t, point: h.point, outwardNormal: e.outward, edgeIndex: i });
    }
  });
  return hits;
}

export function pointInRectInterior(p: Vec2, r: Rect): boolean {
  return (
    p.x > r.x + EPS &&
    p.x < r.x + r.w - EPS &&
    p.y > r.y + EPS &&
    p.y < r.y + r.h - EPS
  );
}

export function pointOnRectBoundary(p: Vec2, r: Rect): boolean {
  const inside =
    p.x >= r.x - EPS && p.x <= r.x + r.w + EPS && p.y >= r.y - EPS && p.y <= r.y + r.h + EPS;
  if (!inside) return false;
  const onX = Math.abs(p.x - r.x) <= EPS || Math.abs(p.x - (r.x + r.w)) <= EPS;
  const onY = Math.abs(p.y - r.y) <= EPS || Math.abs(p.y - (r.y + r.h)) <= EPS;
  return onX || onY;
}

/** 线段是否与闭矩形相交（含触碰、沿边、端点落界）——用于“镜/屏不穿玻璃”校验 */
export function segmentIntersectsRect(a: Vec2, b: Vec2, r: Rect): boolean {
  if (pointInClosedRect(a, r) || pointInClosedRect(b, r)) return true;
  const len = segLen(a, b);
  if (len <= EPS) return false;
  const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  for (const e of rectEdges(r)) {
    const h = raySegment(a, d, e.a, e.b);
    if (h && h.t <= len + EPS) return true;
  }
  return false;
}

function pointInClosedRect(p: Vec2, r: Rect): boolean {
  return (
    p.x >= r.x - EPS &&
    p.x <= r.x + r.w + EPS &&
    p.y >= r.y - EPS &&
    p.y <= r.y + r.h + EPS
  );
}

/** 射线与视野矩形边界的最近交点（逸出点） */
export function rayViewport(o: Vec2, d: Vec2, vp: Rect): RayEdgeHit {
  const hits = rayRectEdges(o, d, vp);
  if (hits.length === 0) {
    // 数值兜底：理论上视野内射线必遇边界
    return {
      t: Number.POSITIVE_INFINITY,
      point: { x: o.x + d.x * 1e9, y: o.y + d.y * 1e9 },
      outwardNormal: { x: -d.x, y: -d.y },
      edgeIndex: -1,
    };
  }
  hits.sort((p, q) => p.t - q.t);
  return hits[0];
}
