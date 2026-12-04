/**
 * IndexedDB 落盘层。
 *
 * v1（分光实验台）三个对象库：
 * - scenes      ：装置 + 撤销/重做历史；
 * - experiments ：追迹实验，按 sceneId#sceneSignature 内容寻址。
 *   装置一旦变化签名即变，旧分光树保留为“旧实验”，新计算绝不会拼入旧子支；
 * - appmeta     ：当前打开的场景/实验等应用状态。
 *
 * v2（薄膜设计模式）新增三个对象库，与分光数据互不污染：
 * - film-projects    ：薄膜项目（双方案膜系、网格、目标）+ 撤销/重做历史；
 * - film-evaluations ：逐点复数求值结果，按 项目#方案#膜系签名#网格签名 内容寻址，
 *   层序或网格变化即换键，旧矩阵不得替新层序确认；
 * - film-qualified   ：合格确认谱（追加式历史，只覆盖确认时的有限网格）。
 *
 * TraceState 自带 frontier（待追支路），因此取消、刷新后可原样恢复并继续同一次追踪。
 */
import type { Scene } from '../engine/devices';
import type { TraceState } from '../engine/tracer';
import type { SchedulePolicy } from '../engine/devices';
import type { FilmProject, QualifiedConfirmation } from '../engine/film/model';
import type { SpectrumEvaluation } from '../engine/film/spectrum';
import type { WavelengthTreeWork } from '../engine/film/productTree';

const DB_NAME = 'beam-splitting-lab';
const DB_VERSION = 2;

export interface SceneRecord {
  id: string;
  scene: Scene;
  past: Scene[];
  future: Scene[];
  createdAt: number;
  updatedAt: number;
}

export interface ExperimentRecord {
  /** `${sceneId}#${sceneSignature}` */
  key: string;
  sceneId: string;
  sceneName: string;
  sceneSignature: string;
  settings: {
    policy: SchedulePolicy;
    maxEvents: number;
    epsilon: number;
  };
  trace: TraceState;
  createdAt: number;
  updatedAt: number;
}

export interface AppMeta {
  key: 'app';
  currentSceneId: string | null;
  /** v2：应用模式（缺省视为分光实验台） */
  mode?: 'beam' | 'film';
  /** v2：薄膜模式下当前打开的项目 id */
  currentFilmProjectId?: string | null;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('scenes')) {
        db.createObjectStore('scenes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('experiments')) {
        const store = db.createObjectStore('experiments', { keyPath: 'key' });
        store.createIndex('sceneId', 'sceneId', { unique: false });
      }
      if (!db.objectStoreNames.contains('appmeta')) {
        db.createObjectStore('appmeta', { keyPath: 'key' });
      }
      // v2 新增：薄膜设计三库
      if (!db.objectStoreNames.contains('film-projects')) {
        db.createObjectStore('film-projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('film-evaluations')) {
        const store = db.createObjectStore('film-evaluations', { keyPath: 'key' });
        store.createIndex('projectId', 'projectId', { unique: false });
      }
      if (!db.objectStoreNames.contains('film-qualified')) {
        const store = db.createObjectStore('film-qualified', { keyPath: 'id' });
        store.createIndex('projectId', 'projectId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function putSceneRecord(rec: SceneRecord): Promise<void> {
  await tx('scenes', 'readwrite', (s) => s.put(rec));
}

export async function getSceneRecord(id: string): Promise<SceneRecord | undefined> {
  return tx('scenes', 'readonly', (s) => s.get(id) as IDBRequest<SceneRecord | undefined>);
}

export async function listSceneRecords(): Promise<SceneRecord[]> {
  return tx('scenes', 'readonly', (s) => s.getAll() as IDBRequest<SceneRecord[]>);
}

export async function deleteSceneRecord(id: string): Promise<void> {
  await tx('scenes', 'readwrite', (s) => s.delete(id));
  const db = await openDb();
  const exps = await listExperiments();
  const stale = exps.filter((e) => e.sceneId === id);
  await Promise.all(stale.map((e) => deleteExperiment(e.key)));
  void db;
}

export function experimentKey(sceneId: string, signature: string): string {
  return `${sceneId}#${signature}`;
}

export async function putExperiment(rec: ExperimentRecord): Promise<void> {
  await tx('experiments', 'readwrite', (s) => s.put(rec));
}

export async function getExperiment(key: string): Promise<ExperimentRecord | undefined> {
  return tx('experiments', 'readonly', (s) => s.get(key) as IDBRequest<ExperimentRecord | undefined>);
}

export async function listExperiments(): Promise<ExperimentRecord[]> {
  return tx('experiments', 'readonly', (s) => s.getAll() as IDBRequest<ExperimentRecord[]>);
}

export async function listExperimentsOfScene(sceneId: string): Promise<ExperimentRecord[]> {
  const db = await openDb();
  return new Promise<ExperimentRecord[]>((resolve, reject) => {
    const t = db.transaction('experiments', 'readonly');
    const idx = t.objectStore('experiments').index('sceneId');
    const req = idx.getAll(sceneId) as IDBRequest<ExperimentRecord[]>;
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteExperiment(key: string): Promise<void> {
  await tx('experiments', 'readwrite', (s) => s.delete(key));
}

export async function getAppMeta(): Promise<AppMeta> {
  const meta = await tx('appmeta', 'readonly', (s) => s.get('app') as IDBRequest<AppMeta | undefined>);
  return meta ?? { key: 'app', currentSceneId: null };
}

export async function putAppMeta(meta: AppMeta): Promise<void> {
  await tx('appmeta', 'readwrite', (s) => s.put(meta));
}

/** 调试/维护：清空全部本地数据 */
export async function wipeAll(): Promise<void> {
  const db = await openDb();
  await Promise.all(
    ['scenes', 'experiments', 'appmeta', 'film-projects', 'film-evaluations', 'film-qualified'].map(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const t = db.transaction(name, 'readwrite');
          const req = t.objectStore(name).clear();
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    ),
  );
}

// ---------------- 薄膜设计模式（v2） ----------------

export interface FilmProjectRecord {
  id: string;
  project: FilmProject;
  past: FilmProject[];
  future: FilmProject[];
  createdAt: number;
  updatedAt: number;
}

export interface FilmEvaluationRecord {
  /** `${projectId}#${stackKey}#${stackSig}#${gridSig}`：层序或网格一变即换键 */
  key: string;
  projectId: string;
  stackKey: 'A' | 'B';
  stackSig: string;
  gridSig: string;
  targetSig: string;
  /** 逐点复数结果（含逐层矩阵、总矩阵 A/B/C/D、Y/r/t、失败原因） */
  evaluation: SpectrumEvaluation;
  /** 每波长初次准备 + 历次改层的工作量（积树路径才有） */
  workLedger: WavelengthTreeWork[] | null;
  /** 求值时的层序 token；确认合格前必须与当前膜系逐一比对 */
  layerOrderToken: string[];
  createdAt: number;
  updatedAt: number;
}

export function filmEvaluationKey(
  projectId: string,
  stackKey: 'A' | 'B',
  stackSig: string,
  gridSig: string,
): string {
  return `${projectId}#${stackKey}#${stackSig}#${gridSig}`;
}

export async function putFilmProjectRecord(rec: FilmProjectRecord): Promise<void> {
  await tx('film-projects', 'readwrite', (s) => s.put(rec));
}

export async function getFilmProjectRecord(id: string): Promise<FilmProjectRecord | undefined> {
  return tx('film-projects', 'readonly', (s) => s.get(id) as IDBRequest<FilmProjectRecord | undefined>);
}

export async function listFilmProjectRecords(): Promise<FilmProjectRecord[]> {
  return tx('film-projects', 'readonly', (s) => s.getAll() as IDBRequest<FilmProjectRecord[]>);
}

export async function deleteFilmProjectRecord(id: string): Promise<void> {
  await tx('film-projects', 'readwrite', (s) => s.delete(id));
  const evals = await listFilmEvaluationsOfProject(id);
  await Promise.all(evals.map((e) => deleteFilmEvaluation(e.key)));
  const qualified = await listFilmQualifiedOfProject(id);
  await Promise.all(qualified.map((q) => deleteFilmQualified(q.id)));
}

export async function putFilmEvaluation(rec: FilmEvaluationRecord): Promise<void> {
  await tx('film-evaluations', 'readwrite', (s) => s.put(rec));
}

export async function getFilmEvaluation(key: string): Promise<FilmEvaluationRecord | undefined> {
  return tx('film-evaluations', 'readonly', (s) => s.get(key) as IDBRequest<FilmEvaluationRecord | undefined>);
}

export async function listFilmEvaluationsOfProject(projectId: string): Promise<FilmEvaluationRecord[]> {
  const db = await openDb();
  return new Promise<FilmEvaluationRecord[]>((resolve, reject) => {
    const t = db.transaction('film-evaluations', 'readonly');
    const req = t.objectStore('film-evaluations').index('projectId').getAll(projectId) as IDBRequest<FilmEvaluationRecord[]>;
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteFilmEvaluation(key: string): Promise<void> {
  await tx('film-evaluations', 'readwrite', (s) => s.delete(key));
}

/** 合格确认谱：追加式留存，永不因新编辑而覆盖 */
export async function putFilmQualified(rec: QualifiedConfirmation): Promise<void> {
  await tx('film-qualified', 'readwrite', (s) => s.put(rec));
}

export async function listFilmQualifiedOfProject(projectId: string): Promise<QualifiedConfirmation[]> {
  const db = await openDb();
  return new Promise<QualifiedConfirmation[]>((resolve, reject) => {
    const t = db.transaction('film-qualified', 'readonly');
    const req = t.objectStore('film-qualified').index('projectId').getAll(projectId) as IDBRequest<QualifiedConfirmation[]>;
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteFilmQualified(id: string): Promise<void> {
  await tx('film-qualified', 'readwrite', (s) => s.delete(id));
}
