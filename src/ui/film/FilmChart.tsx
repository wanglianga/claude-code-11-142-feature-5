import { useMemo } from 'react';
import type { FilmLabApi, StackKey } from '../../state/useFilmLab';
import type { SpectrumEvaluation } from '../../engine/film/spectrum';
import type { WavelengthResult } from '../../engine/film/solver';
import { fmtC, fmtReal } from './format';

const W = 760;
const H = 360;
const PAD_L = 56;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 44;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

const SCHEME_COLOR: Record<StackKey, { r: string; t: string; band: string }> = {
  A: { r: '#38bdf8', t: '#7dd3fc', band: 'rgba(56,189,248,0.10)' },
  B: { r: '#a78bfa', t: '#c4b5fd', band: 'rgba(167,139,250,0.10)' },
};

interface Plotted {
  key: StackKey;
  ev: SpectrumEvaluation;
}

export function FilmSpectrumChart({ lab }: { lab: FilmLabApi }) {
  const { project, sessions, activeStack, selectedWavelength, actions } = lab;
  if (!project) return null;

  const plots: Plotted[] = (['A', 'B'] as const)
    .filter((k) => sessions[k])
    .map((k) => ({ key: k, ev: sessions[k]!.evaluation }));

  const grid = project.grid;
  const xOf = (wl: number) => {
    const span = Math.max(1e-12, grid.end - grid.start);
    return PAD_L + ((wl - grid.start) / span) * PLOT_W;
  };
  const yOf = (v: number) => PAD_T + (1 - Math.min(1, Math.max(0, v))) * PLOT_H;

  const bandY1 = yOf(project.target.rMax);
  const bandY2 = yOf(project.target.rMin);

  const ticks = useMemo(() => {
    // 单点网格（start=end）时只画一个刻度，避免多个同值刻度产生重复 key
    if (grid.end === grid.start) return [{ wl: grid.start, x: xOf(grid.start) }];
    const n = 5;
    return Array.from({ length: n + 1 }, (_, i) => {
      const wl = grid.start + ((grid.end - grid.start) * i) / n;
      return { wl, x: xOf(wl) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid.start, grid.end]);

  const selectFromEvent = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = (x - PAD_L) / PLOT_W;
    if (ratio < 0 || ratio > 1) return;
    const wl = grid.start + ratio * (grid.end - grid.start);
    // 吸附到最近网格点
    const nearest = plots[0]?.ev.points.reduce((best, p) =>
      Math.abs(p.wavelength - wl) < Math.abs(best.wavelength - wl) ? p : best,
    );
    if (nearest) actions.setSelectedWavelength(nearest.wavelength);
  };

  return (
    <section className="panel film-chart-panel">
      <h2>R / T 联动谱（实线=R，虚线=T；点击图中任一点吸附到最近网格波长）</h2>
      {plots.length === 0 ? (
        <p className="hint">尚未求值。在左侧选择“顺序求值”或“积树求值”。</p>
      ) : (
        <svg className="film-chart" viewBox={`0 0 ${W} ${H}`} role="img" onClick={selectFromEvent}>
          {/* 目标反射率带 */}
          <rect
            x={PAD_L}
            y={bandY1}
            width={PLOT_W}
            height={Math.max(0, bandY2 - bandY1)}
            fill="rgba(52,211,153,0.16)"
            stroke="rgba(52,211,153,0.5)"
            strokeDasharray="4 3"
          />
          <text x={PAD_L + 4} y={bandY1 - 3} fill="#34d399" fontSize="11">
            目标 R∈[{project.target.rMin}, {project.target.rMax}]
          </text>

          {/* 网格线与纵轴刻度 */}
          {[0, 0.25, 0.5, 0.75, 1].map((v) => (
            <g key={v}>
              <line x1={PAD_L} y1={yOf(v)} x2={W - PAD_R} y2={yOf(v)} stroke="#1e2c47" strokeWidth={1} />
              <text x={PAD_L - 6} y={yOf(v) + 4} fill="#94a3b8" fontSize="11" textAnchor="end">{v}</text>
            </g>
          ))}
          {ticks.map((t, i) => (
            <g key={`tick-${i}-${t.wl}`}>
              <line x1={t.x} y1={PAD_T} x2={t.x} y2={H - PAD_B} stroke="#16223b" strokeWidth={1} />
              <text x={t.x} y={H - PAD_B + 18} fill="#94a3b8" fontSize="11" textAnchor="middle">
                {t.wl.toFixed(3)}
              </text>
            </g>
          ))}
          <line x1={PAD_L} y1={PAD_T} x2={PAD_L} y2={H - PAD_B} stroke="#475569" />
          <line x1={PAD_L} y1={H - PAD_B} x2={W - PAD_R} y2={H - PAD_B} stroke="#475569" />
          <text x={PAD_L - 42} y={PAD_T - 4} fill="#94a3b8" fontSize="11">R / T</text>
          <text x={W - PAD_R} y={H - 8} fill="#94a3b8" fontSize="11" textAnchor="end">波长 λ（与膜厚同单位）</text>

          {plots.map(({ key, ev }) => {
            const color = schemeColor(key);
            const rPath = buildPath(ev.points, 'R', xOf, yOf);
            const tPath = buildPath(ev.points, 'T', xOf, yOf);
            return (
              <g key={key} opacity={activeStack === key ? 1 : 0.65}>
                <path d={rPath} fill="none" stroke={color.r} strokeWidth={activeStack === key ? 2.2 : 1.6} />
                <path d={tPath} fill="none" stroke={color.t} strokeWidth={1.6} strokeDasharray="6 4" />
                {ev.points.map((p) => {
                  if (!p.ok) {
                    return (
                      <g key={`fail-${key}-${p.wavelength}`}>
                        <line x1={xOf(p.wavelength) - 5} y1={PAD_T + 6} x2={xOf(p.wavelength) + 5} y2={PAD_T + 16} stroke="#f87171" strokeWidth={2} />
                        <line x1={xOf(p.wavelength) + 5} y1={PAD_T + 6} x2={xOf(p.wavelength) - 5} y2={PAD_T + 16} stroke="#f87171" strokeWidth={2} />
                        <text x={xOf(p.wavelength)} y={PAD_T + 28} fill="#f87171" fontSize="10" textAnchor="middle">失败</text>
                      </g>
                    );
                  }
                  return (
                    <circle
                      key={`pt-${key}-${p.wavelength}`}
                      cx={xOf(p.wavelength)}
                      cy={yOf(p.R)}
                      r={selectedWavelength === p.wavelength ? 5 : 2.4}
                      fill={p.inTarget ? color.r : '#fbbf24'}
                      stroke="#0b1220"
                      strokeWidth={1}
                      style={{ cursor: 'pointer' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.setSelectedWavelength(p.wavelength);
                      }}
                    />
                  );
                })}
              </g>
            );
          })}

          {selectedWavelength !== null && (
            <line
              x1={xOf(selectedWavelength)}
              y1={PAD_T}
              x2={xOf(selectedWavelength)}
              y2={H - PAD_B}
              stroke="#e2e8f0"
              strokeWidth={1}
              strokeDasharray="3 3"
              opacity={0.7}
            />
          )}
        </svg>
      )}
      <div className="legend">
        {plots.map(({ key, ev }) => (
          <span key={key} className="legend-item">
            <i style={{ background: schemeColor(key).r }} /> 方案{key} R
            <i className="dash" style={{ background: schemeColor(key).t }} /> 方案{key} T
            <em className={ev.qualified ? 'ok-text' : 'warn-text'}>
              {ev.qualified ? '全部网格点达标' : ev.allComputed ? '存在不达标网格点' : '含计算失败点'}
            </em>
          </span>
        ))}
      </div>
    </section>
  );
}

function schemeColor(key: StackKey) {
  return SCHEME_COLOR[key];
}

function buildPath(
  points: WavelengthResult[],
  field: 'R' | 'T',
  xOf: (wl: number) => number,
  yOf: (v: number) => number,
): string {
  const ok = points.filter((p) => p.ok);
  if (ok.length === 0) return '';
  return ok
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.wavelength).toFixed(2)},${yOf(p[field]).toFixed(2)}`)
    .join(' ');
}

export function WavelengthDetail({ lab }: { lab: FilmLabApi }) {
  const { project, sessions, activeStack, selectedWavelength, forests } = lab;
  if (!project || selectedWavelength === null) {
    return (
      <section className="panel">
        <h2>波长展开详情</h2>
        <p className="hint">在 R/T 图上点击任一位置，吸附到最近网格波长后，在此展开逐层相位 δj、矩阵 Mj 与总矩阵。</p>
      </section>
    );
  }
  const session = sessions[activeStack];
  const point = session?.evaluation.points.find((p) => p.wavelength === selectedWavelength);
  if (!point) {
    return (
      <section className="panel">
        <h2>波长展开详情</h2>
        <p className="hint">当前方案尚未在 λ={fmtReal(selectedWavelength)} 求值。</p>
      </section>
    );
  }

  const work = forests[activeStack]
    ?.workLedger()
    .find((w) => w.wavelength === selectedWavelength)
    ?? session?.workLedger?.find((w) => w.wavelength === selectedWavelength)
    ?? null;

  return (
    <section className="panel film-detail">
      <h2>
        λ = {fmtReal(point.wavelength, 6)} 详情（方案 {activeStack}）
        {point.ok ? <span className="badge ok">计算成功</span> : <span className="badge pending">计算失败</span>}
      </h2>
      {!point.ok && <div className="err-box">失败原因：{point.failure}（R/T 不截断为 0~1）</div>}

      <h3>逐层相位与传输矩阵（按光从 n0 到基底的次序，不可交换）</h3>
      <div className="matrix-scroll">
        <table className="matrix-table">
          <thead>
            <tr><th>#</th><th>层</th><th>nj</th><th>dj</th><th>δj=2π·nj·dj/λ</th><th>Mj（[[a,b],[c,d]]，复数）</th></tr>
          </thead>
          <tbody>
            {point.phases.map((p) => (
              <tr key={p.layerId}>
                <td>{p.index + 1}</td>
                <td>{p.label}</td>
                <td>{fmtReal(p.n, 4)}</td>
                <td>{p.d === 0 ? '0' : fmtReal(p.d, 5)}</td>
                <td>{fmtReal(p.delta, 6)}</td>
                <td className="matrix-cell">
                  a={fmtC(p.matrix.a)}<br />
                  b={fmtC(p.matrix.b)}<br />
                  c={fmtC(p.matrix.c)}<br />
                  d={fmtC(p.matrix.d)}
                </td>
              </tr>
            ))}
            {point.phases.length === 0 && <tr><td colSpan={6}>裸界面（零层）：总矩阵为单位矩阵。</td></tr>}
          </tbody>
        </table>
      </div>

      {point.total && (
        <>
          <h3>总矩阵 M = M1·M2·…·Mk = [[A,B],[C,D]]</h3>
          <table className="stats-table">
            <tbody>
              <tr><td>A</td><td>{fmtC(point.total.a)}</td></tr>
              <tr><td>B</td><td>{fmtC(point.total.b)}</td></tr>
              <tr><td>C</td><td>{fmtC(point.total.c)}</td></tr>
              <tr><td>D</td><td>{fmtC(point.total.d)}</td></tr>
            </tbody>
          </table>
          <h3>导纳 Y、振幅 r/t 与能量 R/T</h3>
          <table className="stats-table">
            <tbody>
              <tr><td>Y=(C+D·ns)/(A+B·ns)</td><td>{fmtC(point.Y)}</td></tr>
              <tr><td>r=(n0−Y)/(n0+Y)</td><td>{fmtC(point.r)}</td></tr>
              <tr><td>t=2n0/(n0A+n0nsB+C+nsD)</td><td>{fmtC(point.t)}</td></tr>
              <tr><td>R=|r|²</td><td>{fmtReal(point.R, 8)}</td></tr>
              <tr><td>T=(ns/n0)·|t|²</td><td>{fmtReal(point.T, 8)}</td></tr>
              <tr className={point.conservationGap > 1e-8 ? 'bad-row' : ''}>
                <td>|R+T−1|（须 ≤1e-8）</td><td>{point.conservationGap.toExponential(3)}</td></tr>
            </tbody>
          </table>
        </>
      )}

      <h3>本波长工作量与保留状态</h3>
      <table className="stats-table">
        <tbody>
          <tr><td>本次求值矩阵乘法 / 复标量乘法</td>
            <td>{point.matrixMultiplications} / {point.scalarMultiplications}</td></tr>
          {work && (
            <>
              <tr><td>初次准备（构建积树）矩阵乘法</td><td>{work.prepareMatrixMuls}（复标量 {work.prepareScalarMuls}）</td></tr>
              {work.updates.map((u) => (
                <tr key={`${u.layerId}-${u.generation}`}>
                  <td>改层代际 {u.generation}（层位置 {u.position + 1}）</td>
                  <td>矩阵乘法 {u.matrixMuls} · 重算节点 {u.rebuiltNodes} · 复用节点 {u.reusedNodes}</td>
                </tr>
              ))}
            </>
          )}
        </tbody>
      </table>
    </section>
  );
}
