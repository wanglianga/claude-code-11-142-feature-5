import type { LabApi } from '../state/useLab';
import type { Device } from '../engine/devices';
import { newId } from '../engine/devices';
import { fmtPower } from './format';

const STOP_LABEL: Record<string, string> = {
  running: '运行中',
  finished: '前沿耗尽',
  budget: '事件预算停下',
  converged: '达到能量精度',
};

const POLICY_LABEL: Record<string, string> = {
  power: '待追功率优先（默认）',
  dfs: '深度优先',
  bfs: '广度优先',
};

export function DevicePanel({ lab }: { lab: LabApi }) {
  const { scene, actions } = lab;
  if (!scene) return null;
  const hasEmitter = scene.devices.some((d) => d.kind === 'emitter');
  const cx = scene.viewport.x + scene.viewport.w / 2;
  const cy = scene.viewport.y + scene.viewport.h / 2;

  const add = (kind: Device['kind']) => {
    if (kind === 'emitter') {
      actions.addDevice({ id: newId('e'), kind, label: '发射器', origin: { x: cx - 200, y: cy }, angleDeg: 0 });
    } else if (kind === 'glass') {
      actions.addDevice({
        id: newId('g'), kind, label: `玻璃 ${scene.devices.filter((d) => d.kind === 'glass').length + 1}`,
        rect: { x: cx - 80, y: cy - 120, w: 160, h: 240 }, ior: 1.5,
      });
    } else {
      const n = scene.devices.filter((d) => d.kind === kind).length + 1;
      actions.addDevice({
        id: newId(kind === 'mirror' ? 'm' : 's'), kind,
        label: kind === 'mirror' ? `镜 M${n}` : `探测屏 S${n}`,
        a: { x: cx, y: cy - 100 }, b: { x: cx, y: cy + 100 },
      });
    }
  };

  return (
    <section className="panel">
      <h2>装置</h2>
      <details className="device-item">
        <summary>
          <span className="chip">视野</span>
          <span className="name-input" style={{ border: 'none', background: 'transparent' }}>
            固定视野边界（须包住全部器件）
          </span>
        </summary>
        <div className="device-fields">
          <NumberField label="视野 x" value={scene.viewport.x}
            onChange={(v) => actions.mutateScene((d) => ({ ...d, viewport: { ...d.viewport, x: v } }))} />
          <NumberField label="视野 y" value={scene.viewport.y}
            onChange={(v) => actions.mutateScene((d) => ({ ...d, viewport: { ...d.viewport, y: v } }))} />
          <NumberField label="视野宽" value={scene.viewport.w}
            onChange={(v) => actions.mutateScene((d) => ({ ...d, viewport: { ...d.viewport, w: v } }))} />
          <NumberField label="视野高" value={scene.viewport.h}
            onChange={(v) => actions.mutateScene((d) => ({ ...d, viewport: { ...d.viewport, h: v } }))} />
        </div>
      </details>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button disabled={hasEmitter} onClick={() => add('emitter')}>＋发射器</button>
        <button onClick={() => add('glass')}>＋玻璃块</button>
        <button onClick={() => add('mirror')}>＋理想镜</button>
        <button onClick={() => add('screen')}>＋探测屏</button>
      </div>
      <ul className="device-list">
        {scene.devices.map((d) => (
          <li key={d.id}>
            <DeviceEditor device={d} lab={lab} />
          </li>
        ))}
      </ul>
      {lab.validation && lab.validation.warnings.length > 0 && (
        <div className="warn-box">
          {lab.validation.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
        </div>
      )}
    </section>
  );
}

function NumberField({ label, value, step, onChange }: {
  label: string;
  value: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : ''}
        step={step ?? 1}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
      />
    </label>
  );
}

function DeviceEditor({ device, lab }: { device: Device; lab: LabApi }) {
  const { actions } = lab;
  const set = (patch: Partial<Device>) => actions.updateDevice(device.id, patch);
  const rename = (label: string) => set({ label } as Partial<Device>);

  return (
    <details className="device-item">
      <summary>
        <span className={`chip chip-${device.kind}`}>
          {device.kind === 'emitter' ? '发射器' : device.kind === 'glass' ? '玻璃' : device.kind === 'mirror' ? '镜' : '屏'}
        </span>
        <input className="name-input" value={device.label} onChange={(e) => rename(e.target.value)} />
        <button className="mini danger" onClick={() => actions.removeDevice(device.id)}>删</button>
      </summary>
      <div className="device-fields">
        {device.kind === 'emitter' && (
          <>
            <NumberField label="原点 x" value={device.origin.x} onChange={(v) => set({ origin: { ...device.origin, x: v } } as Partial<Device>)} />
            <NumberField label="原点 y" value={device.origin.y} onChange={(v) => set({ origin: { ...device.origin, y: v } } as Partial<Device>)} />
            <NumberField label="角度°" step={0.1} value={device.angleDeg} onChange={(v) => set({ angleDeg: v } as Partial<Device>)} />
          </>
        )}
        {(device.kind === 'mirror' || device.kind === 'screen') && (
          <>
            <NumberField label="a.x" value={device.a.x} onChange={(v) => set({ a: { ...device.a, x: v } } as Partial<Device>)} />
            <NumberField label="a.y" value={device.a.y} onChange={(v) => set({ a: { ...device.a, y: v } } as Partial<Device>)} />
            <NumberField label="b.x" value={device.b.x} onChange={(v) => set({ b: { ...device.b, x: v } } as Partial<Device>)} />
            <NumberField label="b.y" value={device.b.y} onChange={(v) => set({ b: { ...device.b, y: v } } as Partial<Device>)} />
          </>
        )}
        {device.kind === 'glass' && (
          <>
            <NumberField label="x" value={device.rect.x} onChange={(v) => set({ rect: { ...device.rect, x: v } } as Partial<Device>)} />
            <NumberField label="y" value={device.rect.y} onChange={(v) => set({ rect: { ...device.rect, y: v } } as Partial<Device>)} />
            <NumberField label="宽" value={device.rect.w} onChange={(v) => set({ rect: { ...device.rect, w: v } } as Partial<Device>)} />
            <NumberField label="高" value={device.rect.h} onChange={(v) => set({ rect: { ...device.rect, h: v } } as Partial<Device>)} />
            <NumberField label="折射率 n" step={0.01} value={device.ior} onChange={(v) => set({ ior: v } as Partial<Device>)} />
          </>
        )}
      </div>
    </details>
  );
}

export function TracePanel({ lab }: { lab: LabApi }) {
  const { settings, actions, tracer, validation, busy } = lab;
  const stats = tracer?.state.stats;
  const invalid = !validation?.ok;

  return (
    <section className="panel">
      <h2>追迹控制</h2>
      <label className="num-field">
        <span>调度策略</span>
        <select value={settings.policy} onChange={(e) => actions.updateSettings({ policy: e.target.value as typeof settings.policy })}>
          {Object.entries(POLICY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <NumberField label="最大事件数" value={settings.maxEvents}
        onChange={(v) => actions.updateSettings({ maxEvents: Math.max(1, Math.round(v)) })} />
      <NumberField label="未追功率容差 ε（0~1）" step={0.000001} value={settings.epsilon}
        onChange={(v) => actions.updateSettings({ epsilon: Math.min(1, Math.max(0, v)) })} />
      <div className="btn-row">
        <button className="primary" disabled={invalid || busy} onClick={() => actions.traceRun()}>运行</button>
        <button disabled={invalid || busy} onClick={() => actions.traceRun(100)}>追 100 事件</button>
        <button disabled={invalid || busy} onClick={actions.traceStep}>单步</button>
        <button disabled={!busy} onClick={actions.traceCancel}>取消</button>
        <button disabled={invalid} onClick={actions.resetTrace}>重置</button>
      </div>
      {invalid && <div className="err-box">装置不合法，修正后才能追迹</div>}
      {stats && (
        <table className="stats-table">
          <tbody>
            <tr><td>已处理事件</td><td>{stats.events} / {tracer?.state.maxEvents}</td></tr>
            <tr><td>停止状态</td><td>{STOP_LABEL[stats.stopReason]}</td></tr>
            <tr><td>分支创建 / 弹出</td><td>{stats.branchesCreated} / {stats.branchesPopped}</td></tr>
            <tr><td>峰值前沿</td><td>{stats.peakFrontier}（当前 {tracer?.state.frontier.length ?? 0}）</td></tr>
            <tr><td>分光 / 全反射</td><td>{stats.splitEvents} / {stats.tirEvents}</td></tr>
            <tr><td>镜反射 / 未解决</td><td>{stats.mirrorEvents} / {stats.unresolvedEvents}</td></tr>
            <tr><td>屏吸收 / 逸出</td><td>{stats.screenEvents} / {stats.escapeEvents}</td></tr>
          </tbody>
        </table>
      )}
      <p className="hint">
        功率优先：单位事件下降 U 最快但前沿大；深度优先：先送达深强支路、前沿小但弱支压栈底、收敛慢；
        广度优先：最公平但峰值前沿最大。弱支路不会被丢弃，预算停下时计入 U 并保留区间。
      </p>
    </section>
  );
}

export function LedgerPanel({ lab }: { lab: LabApi }) {
  const { ledger } = lab;
  if (!ledger) {
    return <section className="panel"><h2>能量账</h2><p className="hint">尚无追迹数据。</p></section>;
  }
  return (
    <section className="panel">
      <h2>
        能量账
        {ledger.converged
          ? <span className="badge ok">达到本次能量精度 U≤ε</span>
          : <span className="badge pending">未收敛（不得把区间中点当实测）</span>}
      </h2>
      <table className="ledger-table">
        <thead>
          <tr><th>探测屏</th><th>已探测 P（下界）</th><th>上界 P+U</th><th>命中</th></tr>
        </thead>
        <tbody>
          {ledger.screens.map((s) => (
            <tr key={s.screenId}>
              <td>{s.label}</td>
              <td>{fmtPower(s.lower)}</td>
              <td>{fmtPower(s.upper)}</td>
              <td>{s.hits}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="stats-table">
        <tbody>
          <tr><td>已探测总量 P</td><td>{fmtPower(ledger.detectedTotal)}</td></tr>
          <tr><td>逸出功率</td><td>{fmtPower(ledger.escapePower)}</td></tr>
          <tr><td>待追功率</td><td>{fmtPower(ledger.pendingPower)}</td></tr>
          <tr><td>未解决功率</td><td>{fmtPower(ledger.unresolvedPower)}</td></tr>
          <tr><td>未追总功率 U（含死支）</td><td><strong>{fmtPower(ledger.remainingU)}</strong></td></tr>
          <tr><td>零功率死支（已计入 U）</td><td>{fmtPower(ledger.deadPower)}</td></tr>
          <tr><td>守恒和 P+逸出+U</td><td>{fmtPower(ledger.conservationSum)}</td></tr>
          <tr className={ledger.conservationGap <= 1e-8 ? '' : 'bad-row'}>
            <td>与 1 的差（须 ≤1e-8）</td><td>{ledger.conservationGap.toExponential(2)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
