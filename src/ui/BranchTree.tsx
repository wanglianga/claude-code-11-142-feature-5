import { useState } from 'react';
import type { LabApi } from '../state/useLab';
import type { BranchRecord } from '../engine/tracer';
import { fmtPower, fmtVec, fmtTime } from './format';

const ROLE_LABEL: Record<BranchRecord['role'], string> = {
  root: '根支',
  reflected: '反射支',
  transmitted: '透射支',
  mirror: '镜反射支',
  terminal: '终止支',
};

const STATUS_LABEL: Record<BranchRecord['status'], string> = {
  pending: '待追',
  done: '已终止',
  unresolved: '未解决',
  dead: '零功率死支',
};

const EVENT_LABEL: Record<string, string> = {
  root: '发射',
  split: '菲涅尔分光',
  tir: '全反射',
  mirror: '理想镜反射',
  screen: '探测屏吸收',
  escape: '逸出视野',
  unresolved: '交点未定',
};

const ROW_CAP = 1000;

export function BranchTree({ lab }: { lab: LabApi }) {
  const { tracer, selectedBranchId, actions } = lab;
  const [filter, setFilter] = useState<'all' | 'unresolved' | 'pending'>('all');
  if (!tracer) {
    return <section className="panel"><h2>分支树</h2><p className="hint">开始追迹后在此逐支查看。</p></section>;
  }
  const branches = tracer.state.branches;
  const rows: { b: BranchRecord; depth: number }[] = [];
  const walk = (id: number, depth: number) => {
    const b = branches[id];
    if (filter === 'all' ||
      (filter === 'unresolved' && b.status === 'unresolved') ||
      (filter === 'pending' && b.status === 'pending')) {
      rows.push({ b, depth });
    }
    for (const c of b.children) walk(c, depth + 1);
  };
  walk(0, 0);

  return (
    <section className="panel">
      <h2>
        分支树（{branches.length} 支）
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">全部</option>
          <option value="pending">仅待追</option>
          <option value="unresolved">仅未解决</option>
        </select>
      </h2>
      <div className="branch-tree">
        {rows.slice(0, ROW_CAP).map(({ b, depth }) => (
          <button
            key={b.id}
            className={`branch-row status-${b.status}${b.id === selectedBranchId ? ' selected' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => actions.setSelectedBranchId(b.id)}
            title={b.reason ?? EVENT_LABEL[b.eventType ?? 'root'] ?? ''}
          >
            <span className="branch-id">#{b.id}</span>
            <span>{ROLE_LABEL[b.role]}</span>
            <span className="branch-power">{fmtPower(b.power, 4)}</span>
            <span className="branch-status">{STATUS_LABEL[b.status]}</span>
          </button>
        ))}
        {rows.length > ROW_CAP && <p className="hint">仅显示前 {ROW_CAP} 行，共 {rows.length} 行；用筛选缩小范围。</p>}
      </div>
      <BranchDetail lab={lab} />
    </section>
  );
}

function BranchDetail({ lab }: { lab: LabApi }) {
  const { tracer, selectedBranchId } = lab;
  if (!tracer || selectedBranchId === null) return null;
  const b = tracer.state.branches[selectedBranchId];
  if (!b) return null;
  const parent = b.parentId !== null ? tracer.state.branches[b.parentId] : null;
  const mediumName = (id: string | null): string =>
    id === null ? '空气 (n=1)' : (lab.scene?.devices.find((d) => d.id === id)?.label ?? id);

  return (
    <div className="branch-detail">
      <h3>支路 #{b.id} 详情</h3>
      <table className="stats-table">
        <tbody>
          <tr><td>角色</td><td>{ROLE_LABEL[b.role]}</td></tr>
          <tr><td>状态 / 事件</td><td>{STATUS_LABEL[b.status]} / {b.eventType ? EVENT_LABEL[b.eventType] : '—'}</td></tr>
          <tr><td>功率</td><td>{b.power.toExponential(6)}</td></tr>
          <tr><td>深度</td><td>{b.depth}</td></tr>
          <tr><td>父支</td><td>{parent ? `#${parent.id}（${ROLE_LABEL[parent.role]}）` : '无'}</td></tr>
          <tr><td>子支</td><td>{b.children.length ? b.children.map((c) => `#${c}`).join('、') : '无'}</td></tr>
          <tr><td>入射介质</td><td>{mediumName(b.mediumIn)}</td></tr>
          <tr><td>出射介质</td><td>{mediumName(b.mediumOut)}</td></tr>
          <tr><td>起点（真实交点）</td><td>{fmtVec(b.start)}</td></tr>
          <tr><td>终点</td><td>{fmtVec(b.end)}</td></tr>
          <tr><td>单位方向 d</td><td>({b.direction.x.toFixed(6)}, {b.direction.y.toFixed(6)})</td></tr>
          {b.c !== null && <tr><td>c = -d·n</td><td>{b.c.toFixed(8)}</td></tr>}
          {b.eta !== null && <tr><td>η = n入/n出</td><td>{b.eta.toFixed(8)}</td></tr>}
          {b.rRatio !== null && <tr><td>反射比例 R</td><td>{b.rRatio.toExponential(6)}</td></tr>}
          {b.tRatio !== null && <tr><td>透射比例 T=1-R</td><td>{b.tRatio.toExponential(6)}</td></tr>}
          {b.tir && <tr><td>全反射</td><td>k&lt;0，R=1，无透射支</td></tr>}
          <tr><td>来源面</td><td>{b.sourceSurface ?? '—'}</td></tr>
          {b.screenId && <tr><td>吸收屏</td><td>{lab.scene?.devices.find((d) => d.id === b.screenId)?.label}</td></tr>}
          {b.reason && <tr className="reason-row"><td>未追/终止原因</td><td>{b.reason}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function ExperimentList({ lab }: { lab: LabApi }) {
  const { experiments, currentExperimentKey, viewingKey, actions } = lab;
  if (experiments.length <= 1) return null;
  return (
    <section className="panel">
      <h2>本装置的实验记录（含旧分光树）</h2>
      <p className="hint">装置变更后旧计算保留为旧实验，新计算不会拼入旧子支。点击只读回看。</p>
      <ul className="exp-list">
        {experiments
          .slice()
          .sort((a, b2) => b2.updatedAt - a.updatedAt)
          .map((e) => {
            const isCurrent = e.key === currentExperimentKey;
            const isViewing = e.key === viewingKey;
            return (
              <li key={e.key} className={isViewing ? 'viewing' : ''}>
                <button className="exp-btn" onClick={() => actions.viewExperiment(e)}>
                  <span className={`sig ${isCurrent ? 'current' : 'stale'}`}>
                    {isCurrent ? '当前装置' : '旧实验'}
                  </span>
                  <span>签名 {e.sceneSignature}</span>
                  <span>{e.settings.policy} · 预算 {e.settings.maxEvents} · ε {e.settings.epsilon}</span>
                  <span>{fmtTime(e.updatedAt)}</span>
                </button>
                {isViewing && <button className="mini" onClick={actions.backToCurrent}>回到当前</button>}
              </li>
            );
          })}
      </ul>
    </section>
  );
}
