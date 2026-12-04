/**
 * 导出 / 导入：
 * - JSON：装置、完整分支树（父子/介质/方向/功率/未追原因）、能量账与设置；
 * - 确认 SVG：独立可打开的矢量图，含装置与按功率着色的分支光路；
 * - 读回重算：仅凭导出 JSON 中的装置重新追迹，验证结果可复现。
 */
import type { Scene } from './devices';
import { validateScene } from './devices';
import type { TraceState } from './tracer';
import { Tracer } from './tracer';
import type { EnergyLedger } from './tracer';
import type { SchedulePolicy } from './devices';
import type { Device } from './devices';

export interface ExportBundle {
  format: 'beam-splitting-lab';
  exportVersion: 1;
  exportedAt: number;
  scene: Scene;
  settings: {
    policy: SchedulePolicy;
    maxEvents: number;
    epsilon: number;
  };
  trace: TraceState | null;
  ledger: EnergyLedger | null;
}

export function buildExport(
  scene: Scene,
  settings: ExportBundle['settings'],
  state: TraceState | null,
  ledger: EnergyLedger | null,
  now: number,
): ExportBundle {
  return {
    format: 'beam-splitting-lab',
    exportVersion: 1,
    exportedAt: now,
    scene: structuredClone(scene),
    settings: structuredClone(settings),
    trace: state ? structuredClone(state) : null,
    ledger: ledger ? structuredClone(ledger) : null,
  };
}

export function parseExport(text: string): ExportBundle {
  const data = JSON.parse(text) as ExportBundle;
  if (data.format !== 'beam-splitting-lab' || data.exportVersion !== 1) {
    throw new Error('文件格式或版本不被支持');
  }
  const v = validateScene(data.scene);
  if (!v.ok) throw new Error(`导入装置不合法：${v.errors.join('；')}`);
  return data;
}

/** 读回重算：用导出的装置与设置从零追迹，返回新的 Tracer（结果应与导出分支一致） */
export function recomputeFromExport(bundle: ExportBundle, now: number, signature: string): Tracer {
  const tracer = Tracer.create(
    bundle.scene,
    signature,
    bundle.settings.policy,
    bundle.settings.maxEvents,
    bundle.settings.epsilon,
    now,
  );
  tracer.run(now);
  return tracer;
}

// ---------------- 确认 SVG ----------------

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;');
}

function powerColor(p: number, status: string): string {
  if (status === 'unresolved') return '#d97706';
  if (p <= 0) return '#9ca3af';
  if (p > 0.3) return '#dc2626';
  if (p > 0.05) return '#ea580c';
  if (p > 0.005) return '#ca8a04';
  if (p > 1e-6) return '#65a30d';
  return '#2563eb';
}

export function buildConfirmationSvg(state: TraceState | null, scene: Scene, ledger: EnergyLedger | null): string {
  const W = scene.viewport.w;
  const H = scene.viewport.h;
  const sy = (y: number): number => H - y;
  const lines: string[] = [];

  lines.push(
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H + 90}" viewBox="0 0 ${W} ${H + 90}" font-family="sans-serif">`,
    `<rect x="0" y="0" width="${W}" height="${H + 90}" fill="#0f172a"/>`,
    `<g>`,
    `<rect x="${scene.viewport.x}" y="${sy(scene.viewport.y + scene.viewport.h)}" width="${scene.viewport.w}" height="${scene.viewport.h}" fill="#111c33" stroke="#475569" stroke-width="2"/>`,
  );

  for (const d of scene.devices as Device[]) {
    if (d.kind === 'glass') {
      const r = d.rect;
      lines.push(
        `<rect x="${r.x}" y="${sy(r.y + r.h)}" width="${r.w}" height="${r.h}" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" stroke-width="2"/>`,
        `<text x="${r.x + 6}" y="${sy(r.y + r.h) + 18}" fill="#7dd3fc" font-size="14">${esc(d.label)} n=${d.ior}</text>`,
      );
    } else if (d.kind === 'mirror') {
      lines.push(
        `<line x1="${d.a.x}" y1="${sy(d.a.y)}" x2="${d.b.x}" y2="${sy(d.b.y)}" stroke="#e2e8f0" stroke-width="5" stroke-linecap="round"/>`,
        `<text x="${(d.a.x + d.b.x) / 2}" y="${sy((d.a.y + d.b.y) / 2) - 8}" fill="#cbd5e1" font-size="13">${esc(d.label)}</text>`,
      );
    } else if (d.kind === 'screen') {
      lines.push(
        `<line x1="${d.a.x}" y1="${sy(d.a.y)}" x2="${d.b.x}" y2="${sy(d.b.y)}" stroke="#a78bfa" stroke-width="6" stroke-dasharray="10 6" stroke-linecap="round"/>`,
        `<text x="${(d.a.x + d.b.x) / 2 + 6}" y="${sy((d.a.y + d.b.y) / 2)}" fill="#c4b5fd" font-size="13">${esc(d.label)}</text>`,
      );
    } else if (d.kind === 'emitter') {
      const r = (d.angleDeg * Math.PI) / 180;
      const ex = d.origin.x + 34 * Math.cos(r);
      const ey = sy(d.origin.y + 34 * Math.sin(r));
      lines.push(
        `<circle cx="${d.origin.x}" cy="${sy(d.origin.y)}" r="9" fill="#f472b6"/>`,
        `<line x1="${d.origin.x}" y1="${sy(d.origin.y)}" x2="${ex}" y2="${ey}" stroke="#f472b6" stroke-width="3" marker-end="url(#arrow)"/>`,
        `<text x="${d.origin.x + 10}" y="${sy(d.origin.y) - 12}" fill="#f9a8d4" font-size="13">${esc(d.label)}</text>`,
      );
    }
  }

  if (state) {
    for (const b of state.branches) {
      if (!b.end) continue;
      const w = Math.max(0.6, Math.min(3.2, 0.6 + Math.log10(1 + b.power * 100) * 0.9));
      const color = powerColor(b.power, b.status);
      lines.push(
        `<line x1="${b.start.x}" y1="${sy(b.start.y)}" x2="${b.end.x}" y2="${sy(b.end.y)}" stroke="${color}" stroke-width="${w.toFixed(2)}" opacity="0.85"/>`,
      );
      if (b.status === 'unresolved') {
        lines.push(`<circle cx="${b.end.x}" cy="${sy(b.end.y)}" r="5" fill="#d97706" stroke="#fff7ed" stroke-width="1.5"/>`);
      }
    }
  }

  lines.push(`</g>`);
  lines.push(
    `<defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L8,3 L0,6 Z" fill="#f472b6"/></marker></defs>`,
  );

  if (ledger && state) {
    const rows = [
      `事件 ${state.stats.events}/${state.maxEvents} · 前沿峰值 ${state.stats.peakFrontier} · 弹出 ${state.stats.branchesPopped}`,
      `已探测 P=${ledger.detectedTotal.toExponential(4)} · 逸出=${ledger.escapePower.toExponential(4)} · 未追 U=${ledger.remainingU.toExponential(4)} · 守恒差=${ledger.conservationGap.toExponential(2)}`,
      ...ledger.screens.map((s) => `${s.label}: [${s.lower.toExponential(4)}, ${s.upper.toExponential(4)}] 命中${s.hits}`),
    ];
    rows.forEach((t, i) =>
      lines.push(`<text x="12" y="${H + 28 + i * 20}" fill="#e2e8f0" font-size="14">${esc(t)}</text>`),
    );
  }

  lines.push(`</svg>`);
  return lines.join('\n');
}
