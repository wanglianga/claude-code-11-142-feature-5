import { useEffect, useRef, useState } from 'react';
import type { FilmLabApi, StackKey } from '../../state/useFilmLab';
import type { FilmLayer } from '../../engine/film/model';
import { quarterWaveExample } from '../../engine/film/model';
import { fmtReal } from './format';

function NumberInput({
  label,
  value,
  step,
  min,
  onCommit,
}: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  onCommit: (v: number) => void;
}) {
  return (
    <label className="num-field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : ''}
        step={step ?? 0.01}
        min={min}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onCommit(v);
        }}
      />
    </label>
  );
}

export function FilmProjectPanel({ lab }: { lab: FilmLabApi }) {
  const { project, allRecords, activeStack, actions } = lab;
  if (!project) return null;
  const stack = activeStack === 'A' ? project.stackA : project.stackB;

  return (
    <section className="panel">
      <h2>薄膜项目</h2>
      <label className="num-field">
        <span>打开项目</span>
        <select value={project.id} onChange={(e) => void actions.openProject(e.target.value)}>
          {allRecords.map((r) => (
            <option key={r.id} value={r.id}>{r.project.name}</option>
          ))}
        </select>
      </label>
      <label className="num-field">
        <span>项目名称</span>
        <input value={project.name} onChange={(e) => actions.renameProject(e.target.value)} />
      </label>
      <div className="btn-row">
        <button onClick={actions.newBlankProject}>＋新项目</button>
        <button
          className="mini"
          onClick={() => actions.createProject(quarterWaveExample())}
        >
          载入四分之一波长示例
        </button>
        <button
          className="mini danger"
          onClick={() => {
            if (window.confirm(`删除项目「${project.name}」及其全部求值与合格记录？`)) {
              void actions.removeProject(project.id);
            }
          }}
        >
          删除项目
        </button>
      </div>

      <div className="stack-tabs" role="tablist">
        {(['A', 'B'] as StackKey[]).map((k) => {
          const status = actions.sessionStatus(k);
          return (
            <button
              key={k}
              role="tab"
              className={`stack-tab ${activeStack === k ? 'active' : ''} status-${status}`}
              onClick={() => actions.setActiveStack(k)}
              title={status === 'current' ? '求值与当前膜系一致' : status === 'stale' ? '膜系已变化，求值陈旧' : '尚未求值'}
            >
              方案 {k}
              <span className={`dot dot-${status}`} />
            </button>
          );
        })}
      </div>

      <label className="num-field">
        <span>方案名称</span>
        <input value={stack.name} onChange={(e) => actions.updateAmbient({ name: e.target.value })} />
      </label>
      <div className="device-fields">
        <NumberInput label="入射介质 n0" value={stack.n0} step={0.1}
          onCommit={(v) => actions.updateAmbient({ n0: v })} />
        <NumberInput label="基底 ns" value={stack.ns} step={0.1}
          onCommit={(v) => actions.updateAmbient({ ns: v })} />
      </div>

      <div className="btn-row">
        <button className="primary" onClick={() => actions.addLayer(activeStack)}>＋膜层</button>
        <span className="hint">共 {stack.layers.length} 层（光从 n0 到 ns 的次序）</span>
      </div>

      <ul className="film-layer-list">
        {stack.layers.map((l, i) => (
          <li key={l.id}>
            <FilmLayerRow lab={lab} layer={l} index={i} stackKey={activeStack} />
          </li>
        ))}
        {stack.layers.length === 0 && <li className="hint">裸界面：无任何膜层，总矩阵为单位矩阵。</li>}
      </ul>

      {lab.validation && lab.validation.warnings.length > 0 && (
        <div className="warn-box">
          {lab.validation.warnings.slice(0, 4).map((w, i) => <div key={i}>⚠ {w}</div>)}
        </div>
      )}
      {lab.validation && !lab.validation.ok && (
        <div className="err-box">
          {lab.validation.errors.slice(0, 4).map((e, i) => <div key={i}>✗ {e}</div>)}
        </div>
      )}
    </section>
  );
}

function FilmLayerRow({
  lab,
  layer,
  index,
  stackKey,
}: {
  lab: FilmLabApi;
  layer: FilmLayer;
  index: number;
  stackKey: StackKey;
}) {
  const { actions } = lab;
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragMoved = useRef(false);

  // 拖厚取消：组件卸载或按 Esc 时，若仍在拖动则整体回滚
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        actions.cancelThicknessDrag();
        setDragging(false);
        dragMoved.current = false;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dragging, actions]);

  return (
    <details className="device-item film-layer-row" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <span className="chip chip-glass">#{index + 1}</span>
        <input
          className="name-input"
          value={layer.label}
          onChange={(e) => actions.updateLayer(stackKey, layer.id, { label: e.target.value })}
        />
        <span className="layer-sum">n={fmtReal(layer.n, 3)} d={layer.d === 0 ? '0（单位阵）' : fmtReal(layer.d, 4)}</span>
      </summary>
      <div className="device-fields">
        <NumberInput label="折射率 nj（>0）" value={layer.n} step={0.05}
          onCommit={(v) => actions.updateLayer(stackKey, layer.id, { n: v })} />
        <NumberInput label="厚度 dj（≥0）" value={layer.d} step={0.005} min={0}
          onCommit={(v) => actions.updateLayer(stackKey, layer.id, { d: Math.max(0, v) })} />
      </div>

      <div
        className="thickness-drag"
        onPointerDown={() => {
          actions.beginThicknessDrag(stackKey, layer.id);
          setDragging(true);
          dragMoved.current = false;
        }}
      >
        <span className="hint">拖厚滑块（同序改层复用积树；Esc 或“取消拖厚”整体回滚）</span>
        <input
          type="range"
          min={0}
          max={Math.max(0.5, layer.d * 2)}
          step={0.0005}
          value={layer.d}
          onChange={(e) => {
            dragMoved.current = true;
            actions.applyThicknessDrag(stackKey, layer.id, Number(e.target.value));
          }}
          onPointerUp={() => {
            if (dragging) {
              actions.endThicknessDrag();
              setDragging(false);
            }
          }}
        />
        {dragging && (
          <button
            className="mini danger"
            onClick={() => {
              actions.cancelThicknessDrag();
              setDragging(false);
              dragMoved.current = false;
            }}
          >
            取消拖厚
          </button>
        )}
      </div>

      <div className="btn-row layer-actions">
        <button className="mini" disabled={index === 0}
          onClick={() => actions.moveLayer(stackKey, layer.id, -1)}>↑ 前移</button>
        <button className="mini" disabled={index === lab.project![stackKey === 'A' ? 'stackA' : 'stackB'].layers.length - 1}
          onClick={() => actions.moveLayer(stackKey, layer.id, 1)}>↓ 后移</button>
        <button className="mini" onClick={() => actions.duplicateLayer(stackKey, layer.id)}>复制</button>
        <button className="mini danger" onClick={() => actions.removeLayer(stackKey, layer.id)}>删层</button>
        <button className="mini" onClick={() => {
          // 设零厚：光谱上等效删层，但保留独立编辑身份
          actions.updateLayer(stackKey, layer.id, { d: 0 });
        }}>设零厚</button>
      </div>
      <div className="hint layer-id">编辑身份 id：{layer.id}</div>
    </details>
  );
}

export function FilmGridTargetPanel({ lab }: { lab: FilmLabApi }) {
  const { project, activeStack, actions, sessions, forests } = lab;
  if (!project) return null;
  const session = sessions[activeStack];
  const status = actions.sessionStatus(activeStack);
  const invalid = lab.validation ? !lab.validation.ok : true;
  const retained = forests[activeStack]?.retainedState() ?? null;

  return (
    <section className="panel">
      <h2>波长网格与目标</h2>
      <div className="device-fields">
        <NumberInput label="网格起点 λ" value={project.grid.start} step={0.05}
          onCommit={(v) => actions.updateGrid({ start: v })} />
        <NumberInput label="网格终点 λ" value={project.grid.end} step={0.05}
          onCommit={(v) => actions.updateGrid({ end: v })} />
        <NumberInput label="点数（正整数）" value={project.grid.points} step={1} min={1}
          onCommit={(v) => actions.updateGrid({ points: Math.max(1, Math.round(v)) })} />
      </div>
      <div className="device-fields">
        <NumberInput label="目标 R 下界" value={project.target.rMin} step={0.01} min={0}
          onCommit={(v) => actions.updateTarget({ rMin: Math.max(0, v) })} />
        <NumberInput label="目标 R 上界" value={project.target.rMax} step={0.01} min={0}
          onCommit={(v) => actions.updateTarget({ rMax: Math.max(0, v) })} />
      </div>

      <div className="btn-row">
        <button className="primary" disabled={invalid}
          onClick={() => actions.runEvaluation(activeStack, 'seq')}>
          顺序求值
        </button>
        <button disabled={invalid}
          onClick={() => actions.runEvaluation(activeStack, 'tree')}>
          积树求值
        </button>
      </div>

      <table className="stats-table">
        <tbody>
          <tr><td>方案 {activeStack} 求值状态</td>
            <td>{status === 'current' ? '当前一致' : status === 'stale' ? '陈旧（编辑后未重算）' : '未求值'}</td></tr>
          {session && (
            <>
              <tr><td>求值方式</td><td>{session.strategy === 'seq' ? '逐点顺序相乘' : '有序矩阵积树'}</td></tr>
              <tr><td>网格点 / 失败点</td>
                <td>{session.evaluation.points.length} / {session.evaluation.points.filter((p) => !p.ok).length}</td></tr>
              <tr><td>峰 R / 谷 R</td>
                <td>{session.evaluation.peak ? fmtReal(session.evaluation.peak.R, 5) : '—'} / {session.evaluation.valley ? fmtReal(session.evaluation.valley.R, 5) : '—'}</td></tr>
              <tr><td>本方案总复矩阵乘法</td><td>{session.evaluation.totalMatrixMuls}</td></tr>
              {retained && (
                <>
                  <tr><td>积树保留节点（每波长/合计）</td>
                    <td>{retained.nodesPerTree} / {retained.totalRetainedNodes}</td></tr>
                  <tr><td>当前改层代际 / 波长数</td><td>{retained.generation} / {retained.wavelengths}</td></tr>
                </>
              )}
            </>
          )}
        </tbody>
      </table>

      <div className="btn-row">
        <button
          className="primary"
          disabled={invalid || status !== 'current' || !session?.evaluation.qualified}
          onClick={() => actions.confirmQualified(activeStack, `方案${activeStack} 手动确认`)}
          title={status !== 'current' ? '求值陈旧，不能确认' : session && !session.evaluation.qualified ? '存在不达标或失败网格点' : ''}
        >
          确认合格
        </button>
        <span className="hint">仅全部 {project.grid.points} 个网格点达标才允许确认；网格外波长未验证。</span>
      </div>
      {lab.lastMessage && <div className="warn-box">{lab.lastMessage}</div>}
    </section>
  );
}

export function QualifiedHistoryPanel({ lab }: { lab: FilmLabApi }) {
  const { qualifiedHistory, actions } = lab;
  if (qualifiedHistory.length === 0) return null;
  return (
    <section className="panel">
      <h2>合格确认历史（{qualifiedHistory.length}）</h2>
      <p className="hint">历史合格谱追加留存，不覆盖新方案的未验证状态；“当前匹配”表示与现在的膜系/网格/目标完全一致。</p>
      <ul className="exp-list">
        {qualifiedHistory
          .slice()
          .sort((a, b) => b.qualifiedAt - a.qualifiedAt)
          .map((q) => {
            const match = actions.qualificationMatch(q);
            return (
              <li key={q.id} className={match ? 'viewing' : ''}>
                <div className="exp-btn">
                  <span className={`sig ${match ? 'current' : 'stale'}`}>
                    {match ? '当前匹配' : '历史/不匹配'}
                  </span>
                  <span>方案 {q.stackKey} · {q.stackName}</span>
                  <span>{q.pointCount} 点 · R∈[{fmtReal(q.minR, 4)}, {fmtReal(q.maxR, 4)}]</span>
                  <span>网格 {q.grid.start}~{q.grid.end}</span>
                </div>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
