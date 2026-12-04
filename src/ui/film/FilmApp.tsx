import { useRef } from 'react';
import { useFilmLab } from '../../state/useFilmLab';
import {
  buildFilmExport,
  parseFilmExport,
} from '../../engine/film/export';
import { evaluateSpectrumSequential } from '../../engine/film/spectrum';
import { gridSignature, stackSignature, targetSignature } from '../../engine/film/model';
import { downloadText, readTextFile, safeFileName } from '../download';
import { FilmGridTargetPanel, FilmProjectPanel, QualifiedHistoryPanel } from './FilmPanels';
import { FilmSpectrumChart, WavelengthDetail } from './FilmChart';

export function FilmApp({ onSwitchMode }: { onSwitchMode: () => void }) {
  const lab = useFilmLab();
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!lab.ready) {
    return <div className="boot">正在打开薄膜设计台（IndexedDB）…</div>;
  }

  const onExport = () => {
    const p = lab.project;
    if (!p) return;
    // 缺少求值的方案现场按顺序路径补算（仅用于导出，不改写会话状态）
    const ensure = (key: 'A' | 'B') => {
      const existing = lab.sessions[key];
      if (existing) return existing.evaluation;
      const stack = key === 'A' ? p.stackA : p.stackB;
      return evaluateSpectrumSequential(stack, p.grid, p.target);
    };
    const evA = ensure('A');
    const evB = ensure('B');
    const bundle = buildFilmExport(
      p,
      evA,
      evB,
      lab.sessions.A?.workLedger ?? null,
      lab.sessions.B?.workLedger ?? null,
      lab.qualifiedHistory,
      Date.now(),
    );
    downloadText(`${safeFileName(p.name)}-thinfilm.json`, JSON.stringify(bundle, null, 2), 'application/json');
  };

  const onImport = async (file: File) => {
    try {
      const text = await readTextFile(file);
      const bundle = parseFilmExport(text);
      const report = await lab.actions.importBundle(bundle);
      window.alert(
        `导入成功并已独立读回重算：${bundle.definition.project.name}\n` +
        `重算 ${report.recomputeOk ? '完全一致' : `发现 ${report.mismatchCount} 处不一致`}`,
      );
    } catch (e) {
      window.alert(`导入失败：${(e as Error).message}`);
    }
  };

  const p = lab.project;
  const sigLine = p
    ? `签名 A:${stackSignature(p.stackA).slice(0, 6)} B:${stackSignature(p.stackB).slice(0, 6)} · 网格 ${gridSignature(p.grid).slice(0, 6)} · 目标 ${targetSignature(p.target).slice(0, 6)}`
    : '';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">🪞 薄膜设计台 <span>Thin-Film Transfer Matrix · 法向入射理想模型</span></div>
        <div className="toolbar">
          <button onClick={onSwitchMode}>切换到分光实验台</button>
          <button onClick={lab.actions.undo} disabled={!lab.record?.past.length}>撤销</button>
          <button onClick={lab.actions.redo} disabled={!lab.record?.future.length}>重做</button>
          <button onClick={onExport} disabled={!p || !lab.validation?.ok}>导出 JSON</button>
          <button onClick={() => fileRef.current?.click()} disabled={!p}>导入 JSON</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImport(f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <main className="layout film-layout">
        <aside className="sidebar left">
          <FilmProjectPanel lab={lab} />
          <FilmGridTargetPanel lab={lab} />
        </aside>

        <section className="canvas-wrap">
          {p && (
            <>
              <div className="canvas-head">
                <h1>{p.name}</h1>
                <div className="meta-line">{sigLine}</div>
                <div className="meta-line">
                  理想无吸收、无色散实折射率；波长与膜厚同单位；结论仅覆盖当前有限网格，网格外未验证，不代表真实镀膜工艺。
                </div>
              </div>
              <FilmSpectrumChart lab={lab} />
              <WavelengthDetail lab={lab} />
            </>
          )}
        </section>

        <aside className="sidebar right">
          <QualifiedHistoryPanel lab={lab} />
          <section className="panel">
            <h2>求值纪律</h2>
            <ul className="hint film-rules">
              <li>每点 R、T 非负且 |R+T−1| ≤ 1e-8；越界或非有限值标“计算失败”，不截断。</li>
              <li>仅全部网格点落入目标 R 区间才允许“确认合格”。</li>
              <li>重排/增删层或换网格后旧求值立即变陈旧，旧矩阵不得替新层序确认。</li>
              <li>拖厚同序改层走积树复用（O(log k)），取消拖厚整体回滚。</li>
              <li>设零厚与删层光谱等效，但层编辑身份相互独立。</li>
            </ul>
          </section>
        </aside>
      </main>
    </div>
  );
}
