/**
 * 应用状态中枢：装置撤销/重做、按内容签名管理实验、追迹生命周期与 IndexedDB 落盘。
 *
 * 关键不变量：
 * - 实验键 = sceneId + sceneSignature；装置任何变化都会换签名，旧树留在库里标为旧实验；
 * - tracer 只在“开始/继续”时由实验记录恢复，取消与刷新后前沿完整保留；
 * - 每次追迹动作后立即落盘 TraceState。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device, Scene, SchedulePolicy } from '../engine/devices';
import { newId, sceneSignature, validateScene } from '../engine/devices';
import { Tracer, type EnergyLedger } from '../engine/tracer';
import type { ExportBundle } from '../engine/export';
import {
  deleteSceneRecord,
  experimentKey,
  getAppMeta,
  getExperiment,
  getSceneRecord,
  listExperimentsOfScene,
  listSceneRecords,
  putAppMeta,
  putExperiment,
  putSceneRecord,
  type ExperimentRecord,
  type SceneRecord,
} from '../db';
import { baselineSlabScene } from '../engine/scenarios';

function buildSeedScene(): Scene {
  return baselineSlabScene();
}

export interface TraceSettings {
  policy: SchedulePolicy;
  maxEvents: number;
  epsilon: number;
}

const DEFAULT_SETTINGS: TraceSettings = {
  policy: 'power',
  maxEvents: 5000,
  epsilon: 1e-6,
};

function persistScene(rec: SceneRecord): void {
  void putSceneRecord(rec);
}

/** 读-改-写 appmeta，保留薄膜模式写入的 mode/currentFilmProjectId 字段 */
function persistMeta(currentSceneId: string | null): void {
  void getAppMeta().then((meta) => {
    void putAppMeta({ ...meta, currentSceneId });
  });
}

export function useLab() {
  const [ready, setReady] = useState(false);
  const [sceneRecord, setSceneRecord] = useState<SceneRecord | null>(null);
  const [allScenes, setAllScenes] = useState<SceneRecord[]>([]);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [settings, setSettings] = useState<TraceSettings>(DEFAULT_SETTINGS);
  const [, setTick] = useState(0);
  const [ledger, setLedger] = useState<EnergyLedger | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<number | null>(null);
  const tracerRef = useRef<Tracer | null>(null);
  /** tracer 创建/恢复时生效的设置快照；运行中改设置不回写旧实验 */
  const tracerSettingsRef = useRef<TraceSettings | null>(null);
  /** 正在查看的旧实验 key；null 表示当前装置对应的实验 */
  const [viewingKey, setViewingKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 分批追迹的取消标志，批间生效 */
  const cancelRef = useRef(false);

  const scene = sceneRecord?.scene ?? null;
  const signature = useMemo(() => (scene ? sceneSignature(scene) : null), [scene]);
  const validation = useMemo(() => (scene ? validateScene(scene) : null), [scene]);

  const refreshExperiments = useCallback(async (sceneId: string) => {
    const list = await listExperimentsOfScene(sceneId);
    setExperiments(list);
    return list;
  }, []);

  // 初始加载（无任何装置时种子一个基准平板，仅做一次）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let scenes = await listSceneRecords();
      const meta = await getAppMeta();
      let rec: SceneRecord | undefined;
      if (meta.currentSceneId) rec = scenes.find((s) => s.id === meta.currentSceneId);
      if (!rec) rec = scenes[0];
      if (!rec) {
        const seed = buildSeedScene();
        rec = {
          id: seed.id,
          scene: seed,
          past: [],
          future: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        await putSceneRecord(rec);
        persistMeta(rec.id);
        scenes = [rec];
      }
      if (cancelled) return;
      setAllScenes(scenes);
      setSceneRecord(rec);
      const list = await listExperimentsOfScene(rec.id);
      if (cancelled) return;
      setExperiments(list);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 装置变化后尝试恢复同签名实验；不同签名则卸载 tracer（旧实验仍可在列表查看）
  useEffect(() => {
    if (!sceneRecord || !signature) return;
    let cancelled = false;
    (async () => {
      const rec = await getExperiment(experimentKey(sceneRecord.id, signature));
      if (cancelled) return;
      // 竞态防护：若读取期间用户已对同一装置签名开始追迹，不得覆盖其 tracer
      if (
        tracerRef.current &&
        tracerRef.current.state.sceneId === sceneRecord.id &&
        tracerRef.current.state.sceneSignature === signature
      ) {
        return;
      }
      if (rec) {
        tracerRef.current = Tracer.restore(rec.trace);
        tracerSettingsRef.current = rec.settings;
        setSettings(rec.settings);
        setLedger(tracerRef.current.ledger());
      } else {
        tracerRef.current = null;
        tracerSettingsRef.current = null;
        setLedger(null);
        setSelectedBranchId(null);
      }
      setViewingKey(null);
      setTick((t) => t + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [sceneRecord, signature]);

  const saveScene = useCallback((rec: SceneRecord) => {
    setSceneRecord(rec);
    persistScene(rec);
    persistMeta(rec.id);
    setAllScenes((prev) => {
      const idx = prev.findIndex((s) => s.id === rec.id);
      const next = [...prev];
      if (idx >= 0) next[idx] = rec;
      else next.push(rec);
      return next;
    });
  }, []);

  /** 以函数式更新修改装置，自动入撤销栈并清空重做栈 */
  const mutateScene = useCallback(
    (updater: (draft: Scene) => Scene) => {
      setSceneRecord((prev) => {
        if (!prev) return prev;
        const nextScene = updater(structuredClone(prev.scene));
        const rec: SceneRecord = {
          ...prev,
          scene: nextScene,
          past: [...prev.past, prev.scene].slice(-50),
          future: [],
          updatedAt: Date.now(),
        };
        persistScene(rec);
        persistMeta(rec.id);
        setAllScenes((old) => {
          const idx = old.findIndex((s) => s.id === rec.id);
          const next = [...old];
          if (idx >= 0) next[idx] = rec;
          else next.push(rec);
          return next;
        });
        return rec;
      });
    },
    [],
  );

  const undo = useCallback(() => {
    setSceneRecord((prev) => {
      if (!prev || prev.past.length === 0) return prev;
      const past = [...prev.past];
      const previous = past.pop()!;
      const rec: SceneRecord = {
        ...prev,
        scene: previous,
        past,
        future: [prev.scene, ...prev.future].slice(0, 50),
        updatedAt: Date.now(),
      };
      persistScene(rec);
      return rec;
    });
  }, []);

  const redo = useCallback(() => {
    setSceneRecord((prev) => {
      if (!prev || prev.future.length === 0) return prev;
      const future = [...prev.future];
      const next = future.shift()!;
      const rec: SceneRecord = {
        ...prev,
        scene: next,
        past: [...prev.past, prev.scene].slice(-50),
        future,
        updatedAt: Date.now(),
      };
      persistScene(rec);
      return rec;
    });
  }, []);

  const openScene = useCallback(async (id: string) => {
    const rec = await getSceneRecord(id);
    if (!rec) return;
    saveScene(rec);
    await refreshExperiments(id);
  }, [refreshExperiments, saveScene]);

  const createScene = useCallback(
    (s: Scene) => {
      const rec: SceneRecord = {
        id: s.id,
        scene: s,
        past: [],
        future: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      saveScene(rec);
      void refreshExperiments(s.id);
    },
    [refreshExperiments, saveScene],
  );

  const importScene = useCallback(
    (s: Scene) => {
      // 导入始终生成新 id，避免与本地装置互相污染
      const clone: Scene = structuredClone(s);
      clone.id = newId('scene');
      clone.name = `${s.name}（导入）`;
      createScene(clone);
      return clone.id;
    },
    [createScene],
  );

  const removeScene = useCallback(async (id: string) => {
    await deleteSceneRecord(id);
    const remain = await listSceneRecords();
    setAllScenes(remain);
    if (sceneRecord?.id === id) {
      const fallback = remain[0] ?? null;
      if (fallback) {
        setSceneRecord(fallback);
        await refreshExperiments(fallback.id);
      } else {
        setSceneRecord(null);
        tracerRef.current = null;
        setLedger(null);
      }
    }
  }, [sceneRecord, refreshExperiments]);

  const persistTrace = useCallback(
    (tracer: Tracer) => {
      if (!sceneRecord || !signature) return;
      const effective = tracerSettingsRef.current ?? settings;
      const rec: ExperimentRecord = {
        key: experimentKey(sceneRecord.id, signature),
        sceneId: sceneRecord.id,
        sceneName: sceneRecord.scene.name,
        sceneSignature: signature,
        settings: effective,
        trace: structuredClone(tracer.state),
        createdAt: tracer.state.createdAt,
        updatedAt: Date.now(),
      };
      void putExperiment(rec);
      void refreshExperiments(sceneRecord.id);
    },
    [sceneRecord, signature, settings, refreshExperiments],
  );

  const ensureTracer = useCallback((): Tracer | null => {
    if (!sceneRecord || !signature || !validation?.ok) return null;
    if (tracerRef.current) return tracerRef.current;
    const tracer = Tracer.create(
      sceneRecord.scene,
      signature,
      settings.policy,
      settings.maxEvents,
      settings.epsilon,
      Date.now(),
    );
    tracerRef.current = tracer;
    tracerSettingsRef.current = settings;
    return tracer;
  }, [sceneRecord, signature, validation, settings]);

  const afterTrace = useCallback((tracer: Tracer) => {
    setLedger({ ...tracer.ledger() });
    persistTrace(tracer);
    setTick((t) => t + 1);
  }, [persistTrace]);

  const traceStep = useCallback(() => {
    const tracer = ensureTracer();
    if (!tracer) return;
    tracer.step(Date.now());
    afterTrace(tracer);
  }, [ensureTracer, afterTrace]);

  const traceRun = useCallback((eventLimit?: number) => {
    const tracer = ensureTracer();
    if (!tracer) return;
    cancelRef.current = false;
    setBusy(true);
    // 分批让出主线程：每批 250 事件，每批落盘一次，取消可在批间生效
    const BATCH = 250;
    let processed = 0;
    const tick = () => {
      if (cancelRef.current) {
        setBusy(false);
        afterTrace(tracer);
        return;
      }
      const before = tracer.state.stats.events;
      const remaining = eventLimit === undefined ? BATCH : Math.min(BATCH, eventLimit - processed);
      tracer.run(Date.now(), remaining);
      processed += tracer.state.stats.events - before;
      afterTrace(tracer);
      const ledgerNow = tracer.ledger();
      const finished =
        tracer.state.frontier.length === 0 ||
        ledgerNow.converged ||
        tracer.state.stats.events >= tracer.state.maxEvents ||
        (eventLimit !== undefined && processed >= eventLimit);
      if (finished) {
        setBusy(false);
        return;
      }
      setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
  }, [ensureTracer, afterTrace]);

  const traceCancel = useCallback(() => {
    // 同步追迹在批间检查该标志；停在最近一个已落盘批次，前沿完整保留
    cancelRef.current = true;
    setBusy(false);
    const tracer = tracerRef.current;
    if (tracer) afterTrace(tracer);
  }, [afterTrace]);

  const resetTrace = useCallback(() => {
    if (!sceneRecord || !signature || !validation?.ok) return;
    const tracer = Tracer.create(
      sceneRecord.scene,
      signature,
      settings.policy,
      settings.maxEvents,
      settings.epsilon,
      Date.now(),
    );
    tracerRef.current = tracer;
    tracerSettingsRef.current = settings;
    setViewingKey(null);
    setSelectedBranchId(null);
    afterTrace(tracer);
  }, [sceneRecord, signature, validation, settings, afterTrace]);

  /** 查看旧实验（只读恢复其 tracer 与能量账，不影响当前装置的实验） */
  const viewExperiment = useCallback((rec: ExperimentRecord) => {
    tracerRef.current = Tracer.restore(rec.trace);
    tracerSettingsRef.current = rec.settings;
    setSettings(rec.settings);
    setLedger(tracerRef.current.ledger());
    setSelectedBranchId(null);
    setViewingKey(rec.key);
    setTick((t) => t + 1);
  }, []);

  const backToCurrent = useCallback(() => {
    if (!sceneRecord || !signature) return;
    setViewingKey(null);
    void getExperiment(experimentKey(sceneRecord.id, signature)).then((rec) => {
      if (rec) {
        tracerRef.current = Tracer.restore(rec.trace);
        tracerSettingsRef.current = rec.settings;
        setSettings(rec.settings);
        setLedger(tracerRef.current.ledger());
      } else {
        tracerRef.current = null;
        tracerSettingsRef.current = null;
        setLedger(null);
      }
      setSelectedBranchId(null);
      setTick((t) => t + 1);
    });
  }, [sceneRecord, signature]);

  const importBundle = useCallback(
    async (bundle: ExportBundle) => {
      // 导入始终生成新 id；tracer 与落盘记录必须共用同一份装置对象
      const clone: Scene = structuredClone(bundle.scene);
      clone.id = newId('scene');
      clone.name = `${bundle.scene.name}（导入）`;
      createScene(clone);
      const sig = sceneSignature(clone);
      const tracer = Tracer.create(
        clone,
        sig,
        bundle.settings.policy,
        bundle.settings.maxEvents,
        bundle.settings.epsilon,
        Date.now(),
      );
      tracer.run(Date.now());
      const rec: ExperimentRecord = {
        key: experimentKey(clone.id, sig),
        sceneId: clone.id,
        sceneName: clone.name,
        sceneSignature: sig,
        settings: bundle.settings,
        trace: structuredClone(tracer.state),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await putExperiment(rec);
      await refreshExperiments(clone.id);
    },
    [createScene, refreshExperiments],
  );

  const updateSettings = useCallback((patch: Partial<TraceSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const addDevice = useCallback((device: Device) => {
    mutateScene((draft) => {
      draft.devices.push(structuredClone(device));
      return draft;
    });
  }, [mutateScene]);

  // ---- 拖拽事务：begin 记录基线，move 不入历史，end 一次性入栈 ----
  const interactionBaseRef = useRef<Scene | null>(null);

  const beginInteraction = useCallback(() => {
    if (sceneRecord) interactionBaseRef.current = structuredClone(sceneRecord.scene);
  }, [sceneRecord]);

  const applyInteraction = useCallback((updater: (draft: Scene) => Scene) => {
    setSceneRecord((prev) => {
      if (!prev) return prev;
      if (!interactionBaseRef.current) {
        interactionBaseRef.current = structuredClone(prev.scene);
      }
      const nextScene = updater(structuredClone(prev.scene));
      const rec: SceneRecord = { ...prev, scene: nextScene, updatedAt: Date.now() };
      persistScene(rec);
      return rec;
    });
  }, []);

  const endInteraction = useCallback(() => {
    const base = interactionBaseRef.current;
    interactionBaseRef.current = null;
    setSceneRecord((prev) => {
      if (!prev || !base || JSON.stringify(base) === JSON.stringify(prev.scene)) return prev;
      const rec: SceneRecord = {
        ...prev,
        past: [...prev.past, base].slice(-50),
        future: [],
        updatedAt: Date.now(),
      };
      persistScene(rec);
      return rec;
    });
  }, []);

  const updateDevice = useCallback((id: string, patch: Partial<Device>) => {
    mutateScene((draft) => {
      draft.devices = draft.devices.map((d) => (d.id === id ? ({ ...d, ...patch } as Device) : d));
      return draft;
    });
  }, [mutateScene]);

  const removeDevice = useCallback((id: string) => {
    mutateScene((draft) => {
      draft.devices = draft.devices.filter((d) => d.id !== id);
      return draft;
    });
  }, [mutateScene]);

  const currentExperimentKey = sceneRecord && signature
    ? experimentKey(sceneRecord.id, signature)
    : null;

  return {
    ready,
    scene,
    sceneRecord,
    allScenes,
    experiments,
    settings,
    ledger,
    busy,
    validation,
    signature,
    tracer: tracerRef.current,
    selectedBranchId,
    currentExperimentKey,
    viewingKey,
    actions: {
      setSelectedBranchId,
      mutateScene,
      undo,
      redo,
      openScene,
      createScene,
      importScene,
      importBundle,
      removeScene,
      traceStep,
      traceRun,
      traceCancel,
      resetTrace,
      viewExperiment,
      backToCurrent,
      updateSettings,
      addDevice,
      updateDevice,
      removeDevice,
      beginInteraction,
      applyInteraction,
      endInteraction,
      refreshExperiments,
    },
  };
}

export type LabApi = ReturnType<typeof useLab>;
