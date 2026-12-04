import { useEffect, useRef, useState } from 'react';
import { useLab } from './state/useLab';
import { SCENARIOS } from './engine/scenarios';
import { buildConfirmationSvg, buildExport, parseExport } from './engine/export';
import { getAppMeta, putAppMeta } from './db';
import { downloadText, readTextFile, safeFileName } from './ui/download';
import SceneSvg from './ui/SceneSvg';
import { DevicePanel, LedgerPanel, TracePanel } from './ui/Panels';
import { BranchTree, ExperimentList } from './ui/BranchTree';
import { FilmApp } from './ui/film/FilmApp';

type AppMode = 'beam' | 'film';

export default function App() {
  const [mode, setMode] = useState<AppMode>('beam');

  // 恢复上次模式（best-effort，不阻塞首屏）
  useEffect(() => {
    void getAppMeta().then((meta) => {
      if (meta.mode === 'film' || meta.mode === 'beam') setMode(meta.mode);
    });
  }, []);

  const switchMode = (next: AppMode) => {
    setMode(next);
    void getAppMeta().then((meta) => void putAppMeta({ ...meta, mode: next }));
  };

  if (mode === 'film') {
    return <FilmApp onSwitchMode={() => switchMode('beam')} />;
  }
  return <BeamLabView onSwitchToFilm={() => switchMode('film')} />;
}

function BeamLabView({ onSwitchToFilm }: { onSwitchToFilm: () => void }) {
  const lab = useLab();
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!lab.ready) {
    return <div className="boot">正在打开本地实验台（IndexedDB）…</div>;
  }

  const readOnly = lab.viewingKey !== null;

  const onExportJson = () => {
    if (!lab.scene) return;
    const bundle = buildExport(
      lab.scene,
      lab.settings,
      lab.tracer?.state ?? null,
      lab.ledger,
      Date.now(),
    );
    downloadText(`${safeFileName(lab.scene.name)}.json`, JSON.stringify(bundle, null, 2), 'application/json');
  };

  const onExportSvg = () => {
    if (!lab.scene) return;
    const svg = buildConfirmationSvg(lab.tracer?.state ?? null, lab.scene, lab.ledger);
    downloadText(`${safeFileName(lab.scene.name)}.svg`, svg, 'image/svg+xml');
  };

  const onImport = async (file: File) => {
    try {
      const text = await readTextFile(file);
      const bundle = parseExport(text);
      await lab.actions.importBundle(bundle);
      window.alert(`导入成功，已按装置读回重算：${bundle.scene.name}`);
    } catch (e) {
      window.alert(`导入失败：${(e as Error).message}`);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">🔦 分光实验台 <span>Beam Splitting Lab</span></div>
        <div className="toolbar">
          <button className="mode-switch" onClick={onSwitchToFilm}>🪞 薄膜设计模式</button>
          <label className="scene-select">
            装置
            <select
              value={lab.sceneRecord?.id ?? ''}
              onChange={(e) => void lab.actions.openScene(e.target.value)}
            >
              {lab.allScenes.map((s) => (
                <option key={s.id} value={s.id}>{s.scene.name}</option>
              ))}
            </select>
          </label>
          <label className="scene-select">
            载入教学场景
            <select
              value=""
              onChange={(e) => {
                const def = SCENARIOS.find((s) => s.key === e.target.value);
                if (def) lab.actions.createScene(def.build());
              }}
            >
              <option value="">— 选择后新建 —</option>
              {SCENARIOS.map((s) => (
                <option key={s.key} value={s.key} title={s.description}>{s.title}</option>
              ))}
            </select>
          </label>
          <button onClick={lab.actions.undo} disabled={!lab.sceneRecord?.past.length}>撤销</button>
          <button onClick={lab.actions.redo} disabled={!lab.sceneRecord?.future.length}>重做</button>
          <button onClick={onExportJson} disabled={!lab.scene}>导出 JSON</button>
          <button onClick={onExportSvg} disabled={!lab.scene}>确认 SVG</button>
          <button onClick={() => fileRef.current?.click()} disabled={!lab.scene}>导入 JSON</button>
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
          <button
            className="danger"
            disabled={!lab.sceneRecord}
            onClick={() => {
              if (lab.sceneRecord && window.confirm(`删除装置「${lab.sceneRecord.scene.name}」及其全部实验？`)) {
                void lab.actions.removeScene(lab.sceneRecord.id);
              }
            }}
          >
            删除装置
          </button>
        </div>
      </header>

      <main className="layout">
        <aside className="sidebar left">
          <DevicePanel lab={lab} />
          <TracePanel lab={lab} />
        </aside>

        <section className="canvas-wrap">
          {lab.scene && (
            <>
              <div className="canvas-head">
                <h1>{lab.scene.name}</h1>
                <div className="meta-line">
                  视野 {lab.scene.viewport.w}×{lab.scene.viewport.h} · 内容签名 {lab.signature}
                </div>
                {readOnly && (
                  <div className="old-banner">
                    正在只读查看旧实验 {lab.viewingKey}，画布编辑已停用。
                    <button className="mini" onClick={lab.actions.backToCurrent}>回到当前装置</button>
                  </div>
                )}
              </div>
              <SceneSvg
                scene={lab.scene}
                tracer={lab.tracer}
                selectedBranchId={lab.selectedBranchId}
                validation={lab.validation}
                readOnly={readOnly}
                onSelectBranch={lab.actions.setSelectedBranchId}
                beginInteraction={lab.actions.beginInteraction}
                applyInteraction={lab.actions.applyInteraction}
                endInteraction={lab.actions.endInteraction}
              />
              <p className="hint canvas-hint">
                拖动器件本体平移，拖端点/角点变形，拖发射器粉色手柄旋转方向；点击光路选择支路。
                视野边界固定包住全部器件，越界拖拽被夹回视野内。
              </p>
            </>
          )}
        </section>

        <aside className="sidebar right">
          <LedgerPanel lab={lab} />
          <BranchTree lab={lab} />
          <ExperimentList lab={lab} />
        </aside>
      </main>
    </div>
  );
}
