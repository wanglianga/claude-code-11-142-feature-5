/**
 * 二维装置画布：
 * - SVG 渲染，数学坐标（x 右、y 上）映射为屏幕坐标（y 翻转）；
 * - 可拖拽：发射器（移动/旋转手柄）、理想镜与探测屏（平移/端点）、玻璃块（平移/角点缩放）；
 * - 分支光路按功率着色，点选支路查看父子与物理量；未解决端点橙色标记。
 */
import { useCallback, useRef } from 'react';
import type { Scene, Device, GlassDevice, SegmentDevice, EmitterDevice } from '../engine/devices';
import type { Tracer, BranchRecord } from '../engine/tracer';
import type { ValidationResult } from '../engine/devices';
import { rayViewport } from '../engine/geometry';
import { EPS } from '../engine/math';

interface DragState {
  type: 'emitter-move' | 'emitter-rotate' | 'seg-move' | 'seg-endpoint' | 'glass-move' | 'glass-resize';
  deviceId: string;
  pointerId: number;
  startX: number;
  startY: number;
  orig: Device;
  endpoint?: 'a' | 'b';
  corner?: 'lo' | 'hi';
}

interface Props {
  scene: Scene;
  tracer: Tracer | null;
  selectedBranchId: number | null;
  validation: ValidationResult | null;
  readOnly: boolean;
  onSelectBranch: (id: number | null) => void;
  beginInteraction: () => void;
  applyInteraction: (updater: (draft: Scene) => Scene) => void;
  endInteraction: () => void;
}

const HANDLE = 7;

function branchColor(b: BranchRecord): string {
  if (b.status === 'unresolved') return '#f59e0b';
  if (b.status === 'dead') return '#6b7280';
  if (b.eventType === 'screen') return '#a78bfa';
  if (b.eventType === 'escape') return '#38bdf8';
  if (b.eventType === 'mirror') return '#e2e8f0';
  if (b.eventType === 'tir') return '#fb7185';
  if (b.power > 0.3) return '#ef4444';
  if (b.power > 0.05) return '#f97316';
  if (b.power > 0.005) return '#eab308';
  if (b.power > 1e-6) return '#84cc16';
  return '#60a5fa';
}

function branchWidth(p: number): number {
  return Math.max(0.8, Math.min(4, 0.8 + Math.log10(1 + p * 200) * 1.1));
}

export default function SceneSvg(props: Props) {
  const { scene, tracer, readOnly } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const vp = scene.viewport;
  const H = vp.h;
  const sy = (y: number) => H - y;

  const toLocal = useCallback((e: React.PointerEvent): { x: number; y: number } => {
    const svg = svgRef.current!;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }, []);

  const clampPoint = (x: number, y: number) => ({
    x: Math.min(vp.x + vp.w, Math.max(vp.x, x)),
    y: Math.min(vp.y + vp.h, Math.max(vp.y, y)),
  });

  const onPointerDown = (st: Omit<DragState, 'pointerId' | 'startX' | 'startY'>) =>
    (e: React.PointerEvent) => {
      if (readOnly) return;
      e.stopPropagation();
      (e.target as Element).setPointerCapture(e.pointerId);
      const p = toLocal(e);
      dragRef.current = {
        ...st,
        pointerId: e.pointerId,
        startX: p.x,
        startY: sy(p.y), // 存数学坐标
        orig: structuredClone(scene.devices.find((d) => d.id === st.deviceId)!),
      };
      props.beginInteraction();
    };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const p = toLocal(e);
    const mathNowY = sy(p.y);
    const ddx = p.x - drag.startX;
    const ddy = mathNowY - drag.startY;
    const orig = drag.orig;

    props.applyInteraction((draft) => {
      const dev = draft.devices.find((d) => d.id === drag.deviceId);
      if (!dev) return draft;
      if (drag.type === 'emitter-move' && dev.kind === 'emitter') {
        const o = orig as EmitterDevice;
        const c = clampPoint(o.origin.x + ddx, o.origin.y + ddy);
        dev.origin = c;
      } else if (drag.type === 'emitter-rotate' && dev.kind === 'emitter') {
        const o = orig as EmitterDevice;
        const ang = (Math.atan2(mathNowY - o.origin.y, p.x - o.origin.x) * 180) / Math.PI;
        dev.angleDeg = Math.round(ang * 10) / 10;
      } else if ((drag.type === 'seg-move' || drag.type === 'seg-endpoint') &&
        (dev.kind === 'mirror' || dev.kind === 'screen')) {
        const s = orig as SegmentDevice;
        if (drag.type === 'seg-move') {
          const ca = clampPoint(s.a.x + ddx, s.a.y + ddy);
          const cb = clampPoint(s.b.x + ddx, s.b.y + ddy);
          dev.a = ca;
          dev.b = cb;
        } else {
          const src = drag.endpoint === 'a' ? s.a : s.b;
          const c = clampPoint(src.x + ddx, src.y + ddy);
          if (drag.endpoint === 'a') dev.a = c;
          else dev.b = c;
        }
      } else if (drag.type === 'glass-move' && dev.kind === 'glass') {
        const g = orig as GlassDevice;
        const nx = Math.min(vp.x + vp.w - g.rect.w, Math.max(vp.x, g.rect.x + ddx));
        const ny = Math.min(vp.y + vp.h - g.rect.h, Math.max(vp.y, g.rect.y + ddy));
        dev.rect = { ...g.rect, x: nx, y: ny };
      } else if (drag.type === 'glass-resize' && dev.kind === 'glass') {
        const g = orig as GlassDevice;
        if (drag.corner === 'lo') {
          const nx = Math.min(g.rect.x + g.rect.w - EPS, Math.max(vp.x, g.rect.x + ddx));
          const ny = Math.min(g.rect.y + g.rect.h - EPS, Math.max(vp.y, g.rect.y + ddy));
          dev.rect = { x: nx, y: ny, w: g.rect.x + g.rect.w - nx, h: g.rect.y + g.rect.h - ny };
        } else {
          const nw = Math.min(vp.x + vp.w - g.rect.x, Math.max(EPS, g.rect.w + ddx));
          const nh = Math.min(vp.y + vp.h - g.rect.y, Math.max(EPS, g.rect.h + ddy));
          dev.rect = { ...g.rect, w: nw, h: nh };
        }
      }
      return draft;
    });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    props.endInteraction();
  };

  const pendingPreview = (b: BranchRecord): { x: number; y: number } | null => {
    if (b.end) return b.end;
    const hit = rayViewport(b.start, b.direction, vp);
    return Number.isFinite(hit.t) ? hit.point : null;
  };

  return (
    <svg
      ref={svgRef}
      className="scene-svg"
      viewBox={`0 0 ${vp.w} ${vp.h}`}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={(e) => {
        if (e.target === svgRef.current) props.onSelectBranch(null);
      }}
    >
      <defs>
        <pattern id="grid" width="50" height="50" patternUnits="userSpaceOnUse">
          <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#1e293b" strokeWidth="1" />
        </pattern>
        <marker id="beam-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
          <path d="M0,0 L7,3 L0,6 Z" fill="#94a3b8" />
        </marker>
      </defs>

      <rect x={vp.x} y={0} width={vp.w} height={vp.h} fill="url(#grid)" stroke="#475569" strokeWidth="2" />

      {/* 分支光路 */}
      <g className="branches">
        {tracer?.state.branches.map((b) => {
          const end = pendingPreview(b);
          if (!end) return null;
          const selected = b.id === props.selectedBranchId;
          return (
            <g key={b.id}>
              <line
                x1={b.start.x}
                y1={sy(b.start.y)}
                x2={end.x}
                y2={sy(end.y)}
                stroke={branchColor(b)}
                strokeWidth={selected ? branchWidth(b.power) + 1.5 : branchWidth(b.power)}
                strokeDasharray={b.status === 'pending' ? '6 5' : undefined}
                opacity={selected ? 1 : 0.82}
                className="branch-line"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSelectBranch(b.id);
                }}
              >
                <title>{`#${b.id} 功率=${b.power.toExponential(3)} ${b.eventType ?? '待追'}`}</title>
              </line>
              {b.status === 'unresolved' && (
                <circle cx={b.end!.x} cy={sy(b.end!.y)} r={5} fill="#f59e0b" stroke="#fff7ed" strokeWidth={1.5} />
              )}
              {b.eventType === 'screen' && (
                <circle cx={b.end!.x} cy={sy(b.end!.y)} r={4} fill="#a78bfa" />
              )}
            </g>
          );
        })}
      </g>

      {/* 装置 */}
      <g className="devices">
        {scene.devices.map((d) => {
          if (d.kind === 'glass') {
            const r = d.rect;
            return (
              <g key={d.id}>
                <rect
                  x={r.x}
                  y={sy(r.y + r.h)}
                  width={r.w}
                  height={r.h}
                  fill="rgba(56,189,248,0.13)"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  className={readOnly ? undefined : 'draggable'}
                  onPointerDown={onPointerDown({ type: 'glass-move', deviceId: d.id, orig: d })}
                />
                <text x={r.x + 6} y={sy(r.y + r.h) + 18} className="device-label" fill="#7dd3fc">
                  {d.label} n={d.ior}
                </text>
                {!readOnly && (
                  <>
                    <rect
                      x={r.x - HANDLE}
                      y={sy(r.y) - HANDLE}
                      width={HANDLE * 2}
                      height={HANDLE * 2}
                      className="handle"
                      onPointerDown={onPointerDown({ type: 'glass-resize', deviceId: d.id, orig: d, corner: 'lo' })}
                    />
                    <rect
                      x={r.x + r.w - HANDLE}
                      y={sy(r.y + r.h) - HANDLE}
                      width={HANDLE * 2}
                      height={HANDLE * 2}
                      className="handle"
                      onPointerDown={onPointerDown({ type: 'glass-resize', deviceId: d.id, orig: d, corner: 'hi' })}
                    />
                  </>
                )}
              </g>
            );
          }
          if (d.kind === 'mirror' || d.kind === 'screen') {
            const color = d.kind === 'mirror' ? '#e2e8f0' : '#a78bfa';
            return (
              <g key={d.id}>
                <line
                  x1={d.a.x}
                  y1={sy(d.a.y)}
                  x2={d.b.x}
                  y2={sy(d.b.y)}
                  stroke="transparent"
                  strokeWidth={16}
                  className={readOnly ? undefined : 'draggable'}
                  onPointerDown={onPointerDown({ type: 'seg-move', deviceId: d.id, orig: d })}
                />
                <line
                  x1={d.a.x}
                  y1={sy(d.a.y)}
                  x2={d.b.x}
                  y2={sy(d.b.y)}
                  stroke={color}
                  strokeWidth={d.kind === 'mirror' ? 5 : 6}
                  strokeDasharray={d.kind === 'screen' ? '10 6' : undefined}
                  strokeLinecap="round"
                  pointerEvents="none"
                />
                <text
                  x={(d.a.x + d.b.x) / 2}
                  y={sy((d.a.y + d.b.y) / 2) - 10}
                  className="device-label"
                  fill={color}
                  textAnchor="middle"
                  pointerEvents="none"
                >
                  {d.label}
                </text>
                {!readOnly && (
                  <>
                    <circle
                      cx={d.a.x}
                      cy={sy(d.a.y)}
                      r={HANDLE}
                      className="handle"
                      onPointerDown={onPointerDown({ type: 'seg-endpoint', deviceId: d.id, orig: d, endpoint: 'a' })}
                    />
                    <circle
                      cx={d.b.x}
                      cy={sy(d.b.y)}
                      r={HANDLE}
                      className="handle"
                      onPointerDown={onPointerDown({ type: 'seg-endpoint', deviceId: d.id, orig: d, endpoint: 'b' })}
                    />
                  </>
                )}
              </g>
            );
          }
          // emitter
          if (d.kind !== 'emitter') return null;
          const ang = (d.angleDeg * Math.PI) / 180;
          const tipX = d.origin.x + 30 * Math.cos(ang);
          const tipY = sy(d.origin.y + 30 * Math.sin(ang));
          return (
            <g key={d.id}>
              <circle
                cx={d.origin.x}
                cy={sy(d.origin.y)}
                r={14}
                fill="#ec4899"
                className={readOnly ? undefined : 'draggable'}
                onPointerDown={onPointerDown({ type: 'emitter-move', deviceId: d.id, orig: d })}
              />
              <line
                x1={d.origin.x}
                y1={sy(d.origin.y)}
                x2={tipX}
                y2={tipY}
                stroke="#f472b6"
                strokeWidth={3}
                markerEnd="url(#beam-arrow)"
                pointerEvents="none"
              />
              <text
                x={d.origin.x + 16}
                y={sy(d.origin.y) - 14}
                className="device-label"
                fill="#f9a8d4"
                pointerEvents="none"
              >
                {d.label} {Math.round(d.angleDeg)}°
              </text>
              {!readOnly && (
                <circle
                  cx={tipX}
                  cy={tipY}
                  r={HANDLE}
                  className="handle handle-rotate"
                  onPointerDown={onPointerDown({ type: 'emitter-rotate', deviceId: d.id, orig: d })}
                />
              )}
            </g>
          );
        })}
      </g>

      {props.validation && !props.validation.ok && (
        <g pointerEvents="none">
          <rect x={8} y={8} width={Math.min(520, vp.w - 16)} height={26 + props.validation.errors.length * 18}
            fill="rgba(127,29,29,0.85)" stroke="#f87171" rx={6} />
          <text x={18} y={27} fill="#fecaca" fontSize={13} fontWeight={700}>装置校验未通过，已暂停追迹：</text>
          {props.validation.errors.map((msg, i) => (
            <text key={i} x={18} y={45 + i * 18} fill="#fecaca" fontSize={12}>· {msg}</text>
          ))}
        </g>
      )}
    </svg>
  );
}
