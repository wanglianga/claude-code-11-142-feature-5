/**
 * 薄膜设计模式状态中枢。
 *
 * 关键不变量（题面）：
 * - 材料/层定义、波长及目标、求值结果、确认谱分别留存（film-projects /
 *   film-evaluations / film-qualified 三个对象库）；
 * - 求值按 (项目, 方案, 膜系签名, 网格签名) 内容寻址：层序或网格一变，旧求值即标为陈旧，
 *   不能用于确认；积树的 orderToken 在确认前再逐一比对，旧矩阵晚到不得替新层序确认；
 * - 局部改层只在同波长、同层序、同邻段时复用积树；重排/增删层或换网格一律全量重建；
 * - 合格确认是追加式历史，任何新编辑都不会覆盖历史合格谱，也不会把新方案伪装成已验证；
 * - 拖厚事务 begin/apply/end/cancel：取消整体回滚，取消期间不产生任何合格确认。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  filmEvaluationKey,
  getAppMeta,
  getFilmEvaluation,
  getFilmProjectRecord,
  listFilmProjectRecords,
  listFilmQualifiedOfProject,
  putAppMeta,
  putFilmEvaluation,
  putFilmProjectRecord,
  putFilmQualified,
  deleteFilmProjectRecord,
  type FilmEvaluationRecord,
  type FilmProjectRecord,
} from '../db';
import {
  gridSignature,
  makeProject,
  newFilmId,
  quarterWaveExample,
  stackSignature,
  targetSignature,
  validateProject,
  type FilmLayer,
  type FilmProject,
  type FilmStack,
  type QualifiedConfirmation,
  type ValidationResult,
} from '../engine/film/model';
import {
  evaluateSpectrumSequential,
  evaluateSpectrumWithTree,
  reevaluateAfterLayerChange,
  type SpectrumEvaluation,
} from '../engine/film/spectrum';
import { ProductTreeForest, type WavelengthTreeWork } from '../engine/film/productTree';
import { recomputeFilmExport, type FilmExportBundle } from '../engine/film/export';

export type EvalStrategy = 'seq' | 'tree';
export type StackKey = 'A' | 'B';

export interface EvalSession {
  evaluation: SpectrumEvaluation;
  workLedger: WavelengthTreeWork[] | null;
  strategy: EvalStrategy;
  stackSig: string;
  gridSig: string;
  targetSig: string;
  orderToken: string[];
  updatedAt: number;
}

export type EvalStatus = 'none' | 'current' | 'stale';

function stackOf(project: FilmProject, key: StackKey): FilmStack {
  return key === 'A' ? project.stackA : project.stackB;
}

function orderTokenOf(stack: FilmStack): string[] {
  return stack.layers.map((l) => l.id);
}

/**
 * 模块级启动锁：React StrictMode 下 effect 会双挂载，两个实例可能同时发现“无项目”
 * 而各自种入一个随机 id 的种子项目。用同一个 Promise 保证全模块只种一次。
 */
let bootPromise: Promise<FilmProjectRecord> | null = null;

function bootFilmProject(): Promise<FilmProjectRecord> {
  if (!bootPromise) {
    bootPromise = (async () => {
      const list = await listFilmProjectRecords();
      const meta = await getAppMeta();
      let rec = meta.currentFilmProjectId ? list.find((r) => r.id === meta.currentFilmProjectId) : undefined;
      if (!rec) rec = list[0];
      if (!rec) {
        const seed = quarterWaveExample();
        rec = {
          id: seed.id,
          project: seed,
          past: [],
          future: [],
          createdAt: seed.createdAt,
          updatedAt: seed.updatedAt,
        };
        await putFilmProjectRecord(rec);
      }
      return rec;
    })();
    // 并发双挂载共享同一 Promise；结算后释放，使后续挂载（或清库后）重新查询
    void bootPromise.finally(() => {
      bootPromise = null;
    });
  }
  return bootPromise;
}

export function useFilmLab() {
  const [ready, setReady] = useState(false);
  const [record, setRecord] = useState<FilmProjectRecord | null>(null);
  const [allRecords, setAllRecords] = useState<FilmProjectRecord[]>([]);
  const [qualifiedHistory, setQualifiedHistory] = useState<QualifiedConfirmation[]>([]);
  const [activeStack, setActiveStack] = useState<StackKey>('A');
  const [selectedWavelength, setSelectedWavelength] = useState<number | null>(null);
  const [lastMessage, setLastMessage] = useState<string | null>(null);

  /** 每方案的求值会话（内存）；积树实例不可序列化，单独放 ref */
  const sessionsRef = useRef<{ A?: EvalSession; B?: EvalSession }>({});
  const forestsRef = useRef<{ A?: ProductTreeForest; B?: ProductTreeForest }>({});
  const [, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  const project = record?.project ?? null;

  /** 读-改-写 appmeta，避免把分光模式的 currentSceneId 冲掉 */
  const saveMeta = useCallback((patch: Partial<NonNullable<ReturnType<typeof getAppMeta> extends Promise<infer M> ? M : never>>) => {
    void getAppMeta().then((meta) => {
      void putAppMeta({ ...meta, ...patch });
    });
  }, []);

  const validation: ValidationResult | null = useMemo(
    () => (project ? validateProject(project) : null),
    [project],
  );

  const sigsOf = useCallback((p: FilmProject, key: StackKey) => {
    const stack = stackOf(p, key);
    return {
      stackSig: stackSignature(stack),
      gridSig: gridSignature(p.grid),
      targetSig: targetSignature(p.target),
      orderToken: orderTokenOf(stack),
    };
  }, []);

  const sessionStatus = useCallback(
    (key: StackKey): EvalStatus => {
      if (!project) return 'none';
      const session = sessionsRef.current[key];
      if (!session) return 'none';
      const sig = sigsOf(project, key);
      const same =
        session.stackSig === sig.stackSig &&
        session.gridSig === sig.gridSig &&
        session.targetSig === sig.targetSig;
      return same ? 'current' : 'stale';
    },
    [project, sigsOf],
  );

  // 初始加载：打开上次项目，无任何项目时通过模块级启动锁种子四分之一波长示例（仅一次）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const rec = await bootFilmProject();
      if (cancelled) return;
      saveMeta({ mode: 'film', currentFilmProjectId: rec.id });
      setAllRecords(await listFilmProjectRecords());
      setRecord(rec);
      await restoreSessions(rec);
      const q = await listFilmQualifiedOfProject(rec.id);
      if (cancelled) return;
      setQualifiedHistory(q);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 刷新恢复：从 IDB 读回每方案最近求值。积树实例不可序列化，
   * 对带工作量台账的 tree 会话按当前膜系与网格重建一片新积树林，
   * 使刷新后的同序拖厚仍能走 O(log k) 复用；seq 会话不重建。
   */
  const restoreSessions = async (rec: FilmProjectRecord) => {
    sessionsRef.current = {};
    forestsRef.current = {};
    for (const key of ['A', 'B'] as const) {
      const sig = sigsOf(rec.project, key);
      const dbRec = await getFilmEvaluation(
        filmEvaluationKey(rec.id, key, sig.stackSig, sig.gridSig),
      );
      if (dbRec) {
        sessionsRef.current[key] = {
          evaluation: dbRec.evaluation,
          workLedger: dbRec.workLedger,
          strategy: dbRec.workLedger ? 'tree' : 'seq',
          stackSig: dbRec.stackSig,
          gridSig: dbRec.gridSig,
          targetSig: dbRec.targetSig,
          orderToken: dbRec.layerOrderToken,
          updatedAt: dbRec.updatedAt,
        };
        if (dbRec.workLedger) {
          const stack = stackOf(rec.project, key);
          // 键已含膜系+网格签名，能读到即代表层序与网格一致，可安全重建
          forestsRef.current[key] = new ProductTreeForest(stack, dbRec.evaluation.wavelengths);
        }
      }
    }
    refresh();
  };

  const persistRecord = useCallback((rec: FilmProjectRecord) => {
    setRecord(rec);
    void putFilmProjectRecord(rec);
    saveMeta({ mode: 'film', currentFilmProjectId: rec.id });
    setAllRecords((prev) => {
      const idx = prev.findIndex((r) => r.id === rec.id);
      const next = [...prev];
      if (idx >= 0) next[idx] = rec;
      else next.push(rec);
      return next;
    });
  }, []);

  /** 以函数式更新修改项目，自动入撤销栈并清空重做栈 */
  const mutateProject = useCallback(
    (updater: (draft: FilmProject) => FilmProject) => {
      setRecord((prev) => {
        if (!prev) return prev;
        const nextProject: FilmProject = { ...updater(structuredClone(prev.project)), updatedAt: Date.now() };
        const rec: FilmProjectRecord = {
          ...prev,
          project: nextProject,
          past: [...prev.past, prev.project].slice(-50),
          future: [],
          updatedAt: Date.now(),
        };
        void putFilmProjectRecord(rec);
        saveMeta({ mode: 'film', currentFilmProjectId: rec.id });
        setAllRecords((old) => {
          const idx = old.findIndex((r) => r.id === rec.id);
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
    setRecord((prev) => {
      if (!prev || prev.past.length === 0) return prev;
      const past = [...prev.past];
      const previous = past.pop()!;
      const rec: FilmProjectRecord = {
        ...prev,
        project: previous,
        past,
        future: [prev.project, ...prev.future].slice(0, 50),
        updatedAt: Date.now(),
      };
      void putFilmProjectRecord(rec);
      return rec;
    });
  }, []);

  const redo = useCallback(() => {
    setRecord((prev) => {
      if (!prev || prev.future.length === 0) return prev;
      const future = [...prev.future];
      const next = future.shift()!;
      const rec: FilmProjectRecord = {
        ...prev,
        project: next,
        past: [...prev.past, prev.project].slice(-50),
        future,
        updatedAt: Date.now(),
      };
      void putFilmProjectRecord(rec);
      return rec;
    });
  }, []);

  const openProject = useCallback(
    async (id: string) => {
      const rec = await getFilmProjectRecord(id);
      if (!rec) return;
      persistRecord(rec);
      setQualifiedHistory(await listFilmQualifiedOfProject(id));
      setSelectedWavelength(null);
      await restoreSessions(rec);
    },
    [persistRecord],
  );

  const createProject = useCallback(
    (p: FilmProject) => {
      const rec: FilmProjectRecord = {
        id: p.id,
        project: p,
        past: [],
        future: [],
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
      persistRecord(rec);
      setQualifiedHistory([]);
      sessionsRef.current = {};
      forestsRef.current = {};
      setSelectedWavelength(null);
      refresh();
    },
    [persistRecord, refresh],
  );

  const removeProject = useCallback(
    async (id: string) => {
      await deleteFilmProjectRecord(id);
      const remain = await listFilmProjectRecords();
      setAllRecords(remain);
      if (record?.id === id) {
        if (remain[0]) {
          await openProject(remain[0].id);
        } else {
          const seed = quarterWaveExample();
          const rec: FilmProjectRecord = {
            id: seed.id,
            project: seed,
            past: [],
            future: [],
            createdAt: seed.createdAt,
            updatedAt: seed.updatedAt,
          };
          await putFilmProjectRecord(rec);
          setRecord(rec);
          setQualifiedHistory([]);
          sessionsRef.current = {};
          forestsRef.current = {};
        }
      }
    },
    [record, openProject],
  );

  /** 落盘一次求值（定义、目标、求值分别留存） */
  const persistEvaluation = useCallback(
    (key: StackKey, session: EvalSession, projectId?: string) => {
      const pid = projectId ?? record?.id;
      if (!pid) return;
      const rec: FilmEvaluationRecord = {
        key: filmEvaluationKey(pid, key, session.stackSig, session.gridSig),
        projectId: pid,
        stackKey: key,
        stackSig: session.stackSig,
        gridSig: session.gridSig,
        targetSig: session.targetSig,
        evaluation: structuredClone(session.evaluation),
        workLedger: session.workLedger ? structuredClone(session.workLedger) : null,
        layerOrderToken: [...session.orderToken],
        createdAt: session.updatedAt,
        updatedAt: Date.now(),
      };
      void putFilmEvaluation(rec);
    },
    [record],
  );

  /** 显式求值：顺序路径或积树路径 */
  const runEvaluation = useCallback(
    (key: StackKey, strategy: EvalStrategy) => {
      if (!record) return;
      const p = record.project;
      const stack = stackOf(p, key);
      const sig = sigsOf(p, key);
      if (strategy === 'seq') {
        const evaluation = evaluateSpectrumSequential(stack, p.grid, p.target);
        const session: EvalSession = {
          evaluation,
          workLedger: null,
          strategy,
          ...sig,
          updatedAt: Date.now(),
        };
        sessionsRef.current[key] = session;
        forestsRef.current[key] = undefined;
        persistEvaluation(key, session);
      } else {
        const { evaluation, forest } = evaluateSpectrumWithTree(stack, p.grid, p.target);
        const session: EvalSession = {
          evaluation,
          workLedger: forest.workLedger(),
          strategy,
          ...sig,
          updatedAt: Date.now(),
        };
        sessionsRef.current[key] = session;
        forestsRef.current[key] = forest;
        persistEvaluation(key, session);
      }
      setLastMessage(`方案 ${key} 已按${strategy === 'seq' ? '逐点顺序相乘' : '有序矩阵积树'}完成 ${p.grid.points} 个波长求值`);
      refresh();
    },
    [record, sigsOf, persistEvaluation, refresh],
  );

  // ---- 膜层编辑（作用于当前激活方案） ----
  const editStack = useCallback(
    (key: StackKey, updater: (draft: FilmStack) => FilmStack) => {
      mutateProject((draft) => {
        if (key === 'A') draft.stackA = updater(structuredClone(draft.stackA));
        else draft.stackB = updater(structuredClone(draft.stackB));
        return draft;
      });
    },
    [mutateProject],
  );

  const addLayer = useCallback(
    (key: StackKey) => {
      editStack(key, (s) => ({
        ...s,
        layers: [...s.layers, { id: newFilmId('layer'), label: `膜层 ${s.layers.length + 1}`, n: 1.5, d: 0.05 }],
      }));
    },
    [editStack],
  );

  const updateLayer = useCallback(
    (key: StackKey, layerId: string, patch: Partial<Omit<FilmLayer, 'id'>>) => {
      editStack(key, (s) => ({
        ...s,
        layers: s.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
      }));
    },
    [editStack],
  );

  const removeLayer = useCallback(
    (key: StackKey, layerId: string) => {
      editStack(key, (s) => ({ ...s, layers: s.layers.filter((l) => l.id !== layerId) }));
    },
    [editStack],
  );

  const duplicateLayer = useCallback(
    (key: StackKey, layerId: string) => {
      editStack(key, (s) => {
        const idx = s.layers.findIndex((l) => l.id === layerId);
        if (idx < 0) return s;
        const src = s.layers[idx];
        const copy: FilmLayer = { ...structuredClone(src), id: newFilmId('layer'), label: `${src.label} 副本` };
        const layers = [...s.layers];
        layers.splice(idx + 1, 0, copy);
        return { ...s, layers };
      });
    },
    [editStack],
  );

  const moveLayer = useCallback(
    (key: StackKey, layerId: string, dir: -1 | 1) => {
      editStack(key, (s) => {
        const idx = s.layers.findIndex((l) => l.id === layerId);
        const j = idx + dir;
        if (idx < 0 || j < 0 || j >= s.layers.length) return s;
        const layers = [...s.layers];
        const [item] = layers.splice(idx, 1);
        layers.splice(j, 0, item);
        return { ...s, layers };
      });
    },
    [editStack],
  );

  const updateAmbient = useCallback(
    (patch: Partial<Pick<FilmStack, 'n0' | 'ns' | 'name'>>) => {
      editStack(activeStack, (s) => ({ ...s, ...patch }));
    },
    [editStack, activeStack],
  );

  const updateGrid = useCallback(
    (patch: Partial<FilmProject['grid']>) => {
      mutateProject((draft) => ({ ...draft, grid: { ...draft.grid, ...patch } }));
    },
    [mutateProject],
  );

  const updateTarget = useCallback(
    (patch: Partial<FilmProject['target']>) => {
      mutateProject((draft) => ({ ...draft, target: { ...draft.target, ...patch } }));
    },
    [mutateProject],
  );

  const renameProject = useCallback(
    (name: string) => mutateProject((draft) => ({ ...draft, name })),
    [mutateProject],
  );

  // ---- 拖厚事务：begin 记基线，apply 不入历史并增量求值，end 一次入栈，cancel 整体回滚 ----
  const dragBaseRef = useRef<{ project: FilmProject; key: StackKey; layerId: string } | null>(null);

  const beginThicknessDrag = useCallback(
    (key: StackKey, layerId: string) => {
      if (!record) return;
      dragBaseRef.current = { project: structuredClone(record.project), key, layerId };
    },
    [record],
  );

  const applyThicknessDrag = useCallback(
    (key: StackKey, layerId: string, d: number) => {
      if (!record || !dragBaseRef.current) return;
      // 先更新画面数据（不入撤销栈）
      const live: FilmProject = structuredClone(record.project);
      const stack = stackOf(live, key);
      const idx = stack.layers.findIndex((l) => l.id === layerId);
      if (idx < 0) return;
      const layer = stack.layers[idx];
      stack.layers[idx] = { ...layer, d: Math.max(0, d) };
      const liveRec: FilmProjectRecord = { ...record, project: live, updatedAt: Date.now() };
      setRecord(liveRec);
      void putFilmProjectRecord(liveRec);

      // 同序且同网格时复用积树；否则退化为逐点顺序全量求解（仍然正确，只是无复用）
      const session = sessionsRef.current[key];
      const forest = forestsRef.current[key];
      const sig = sigsOf(live, key);
      if (session && forest && session.gridSig === sig.gridSig) {
        try {
          forest.assertSameOrder(stack);
          const evaluation = reevaluateAfterLayerChange(
            forest,
            stack,
            live.target,
            layerId,
            stack.layers[idx].n,
            stack.layers[idx].d,
          );
          const next: EvalSession = {
            ...session,
            evaluation,
            workLedger: forest.workLedger(),
            stackSig: sig.stackSig,
            gridSig: sig.gridSig,
            targetSig: sig.targetSig,
            orderToken: sig.orderToken,
            updatedAt: Date.now(),
          };
          sessionsRef.current[key] = next;
          persistEvaluation(key, next);
          refresh();
          return;
        } catch {
          // 层序不符则落到顺序路径
        }
      }
      if (session) {
        const evaluation = evaluateSpectrumSequential(stack, live.grid, live.target);
        const next: EvalSession = {
          ...session,
          evaluation,
          // 已脱离积树复用条件（换网格/层序不符）：如实改为顺序路径并清空旧工作量台账
          strategy: 'seq',
          workLedger: null,
          stackSig: sig.stackSig,
          gridSig: sig.gridSig,
          targetSig: sig.targetSig,
          orderToken: sig.orderToken,
          updatedAt: Date.now(),
        };
        sessionsRef.current[key] = next;
        forestsRef.current[key] = undefined;
        persistEvaluation(key, next);
        refresh();
      }
    },
    [record, sigsOf, persistEvaluation, refresh],
  );

  const endThicknessDrag = useCallback(() => {
    const base = dragBaseRef.current;
    dragBaseRef.current = null;
    if (!record || !base) return;
    setRecord((prev) => {
      if (!prev) return prev;
      if (JSON.stringify(base.project) === JSON.stringify(prev.project)) return prev;
      const rec: FilmProjectRecord = {
        ...prev,
        past: [...prev.past, base.project].slice(-50),
        future: [],
        updatedAt: Date.now(),
      };
      void putFilmProjectRecord(rec);
      return rec;
    });
  }, [record]);

  const cancelThicknessDrag = useCallback(() => {
    const base = dragBaseRef.current;
    dragBaseRef.current = null;
    if (!record || !base) return;
    // 整体回滚到拖前项目，并把该方案求值恢复到拖前状态
    const rec: FilmProjectRecord = { ...record, project: structuredClone(base.project), updatedAt: Date.now() };
    persistRecord(rec);
    forestsRef.current[base.key] = undefined;
    void restoreSessions(rec);
    setLastMessage('已取消拖厚，膜系与求值恢复到拖动前');
  }, [record, persistRecord]);

  /** 合格确认：仅当求值当前、orderToken 逐一相符、全部网格点达标时允许 */
  const confirmQualified = useCallback(
    (key: StackKey, note: string): QualifiedConfirmation | null => {
      if (!record) return null;
      const status = sessionStatus(key);
      if (status !== 'current') {
        setLastMessage('求值已陈旧（膜系/网格/目标发生变化），请重新求值后再确认');
        return null;
      }
      const session = sessionsRef.current[key]!;
      if (!session.evaluation.qualified) {
        setLastMessage('仍有网格点不满足目标反射率区间或存在计算失败点，不能确认合格');
        return null;
      }
      const token = orderTokenOf(stackOf(record.project, key));
      if (token.length !== session.orderToken.length || token.some((id, i) => id !== session.orderToken[i])) {
        setLastMessage('层序与求值时不一致，旧矩阵不得替新层序确认');
        return null;
      }
      const okPoints = session.evaluation.points.filter((p) => p.ok);
      const confirmation: QualifiedConfirmation = {
        id: newFilmId('qual'),
        projectId: record.id,
        stackKey: key,
        stackId: stackOf(record.project, key).id,
        stackName: stackOf(record.project, key).name,
        stackSig: session.stackSig,
        gridSig: session.gridSig,
        targetSig: session.targetSig,
        grid: structuredClone(record.project.grid),
        target: structuredClone(record.project.target),
        layerOrderToken: token,
        pointCount: session.evaluation.points.length,
        minR: Math.min(...okPoints.map((p) => p.R)),
        maxR: Math.max(...okPoints.map((p) => p.R)),
        qualifiedAt: Date.now(),
        note,
      };
      void putFilmQualified(confirmation);
      setQualifiedHistory((prev) => [...prev, confirmation]);
      setLastMessage(`方案 ${key} 已确认合格（仅覆盖 ${confirmation.pointCount} 个网格点，网格外未验证）`);
      return confirmation;
    },
    [record, sessionStatus],
  );

  /** 历史合格谱是否仍对应当前膜系+网格+目标 */
  const qualificationMatch = useCallback(
    (q: QualifiedConfirmation): boolean => {
      if (!project) return false;
      const sig = sigsOf(project, q.stackKey);
      return q.stackSig === sig.stackSig && q.gridSig === sig.gridSig && q.targetSig === sig.targetSig;
    },
    [project, sigsOf],
  );

  /** 导入薄膜 JSON：始终新建项目，再独立读回重算并落盘求值 */
  const importBundle = useCallback(
    async (bundle: FilmExportBundle): Promise<{ projectId: string; recomputeOk: boolean; mismatchCount: number }> => {
      const report = recomputeFilmExport(bundle);
      const p: FilmProject = structuredClone(bundle.definition.project);
      p.id = newFilmId('proj');
      p.name = `${p.name}（导入）`;
      const rec: FilmProjectRecord = {
        id: p.id,
        project: p,
        past: [],
        future: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await putFilmProjectRecord(rec);
      // 立即按导入定义独立重算并落盘，保证刷新后可恢复（不依赖旧 record 闭包）
      for (const key of ['A', 'B'] as const) {
        const stack = stackOf(p, key);
        const sig = {
          stackSig: stackSignature(stack),
          gridSig: gridSignature(p.grid),
          targetSig: targetSignature(p.target),
          orderToken: orderTokenOf(stack),
        };
        const evaluation = evaluateSpectrumSequential(stack, p.grid, p.target);
        const session: EvalSession = {
          evaluation,
          workLedger: null,
          strategy: 'seq',
          ...sig,
          updatedAt: Date.now(),
        };
        persistEvaluation(key, session, p.id);
      }
      persistRecord(rec);
      setQualifiedHistory(await listFilmQualifiedOfProject(p.id));
      await restoreSessions(rec);
      return { projectId: p.id, recomputeOk: report.ok, mismatchCount: report.mismatches.length };
    },
    [persistEvaluation, persistRecord],
  );

  const newBlankProject = useCallback(() => {
    createProject(makeProject('未命名薄膜项目'));
  }, [createProject]);

  return {
    ready,
    project,
    record,
    allRecords,
    validation,
    activeStack,
    selectedWavelength,
    qualifiedHistory,
    lastMessage,
    sessions: sessionsRef.current,
    forests: forestsRef.current,
    actions: {
      setActiveStack,
      setSelectedWavelength,
      setLastMessage,
      openProject,
      createProject,
      newBlankProject,
      removeProject,
      renameProject,
      undo,
      redo,
      runEvaluation,
      sessionStatus,
      addLayer,
      updateLayer,
      removeLayer,
      duplicateLayer,
      moveLayer,
      updateAmbient,
      updateGrid,
      updateTarget,
      beginThicknessDrag,
      applyThicknessDrag,
      endThicknessDrag,
      cancelThicknessDrag,
      confirmQualified,
      qualificationMatch,
      importBundle,
    },
  };
}

export type FilmLabApi = ReturnType<typeof useFilmLab>;
