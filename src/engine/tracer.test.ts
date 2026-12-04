import { describe, expect, it } from 'vitest';
import { fresnelSplit, mirrorReflect } from './physics';
import { raySegment } from './geometry';
import {
  SCENARIOS,
  baselineSlabScene,
  grazingScene,
  insideEmitScene,
  mirrorLoopScene,
  multiBoardScene,
  tirScene,
  unresolvedCornerScene,
} from './scenarios';
import { sceneSignature, validateScene } from './devices';
import { Tracer, type BranchRecord, type TraceState } from './tracer';
import { buildExport, parseExport, recomputeFromExport } from './export';
import { EPS } from './math';

const NOW = 1_700_000_000_000;

function runTrace(scene: ReturnType<typeof baselineSlabScene>, opts?: {
  policy?: 'dfs' | 'power' | 'bfs';
  maxEvents?: number;
  epsilon?: number;
}) {
  const sig = sceneSignature(scene);
  const tracer = Tracer.create(
    scene,
    sig,
    opts?.policy ?? 'power',
    opts?.maxEvents ?? 100_000,
    opts?.epsilon ?? 1e-12,
    NOW,
  );
  tracer.run(NOW);
  return { tracer, sig };
}

function findChild(branches: BranchRecord[], parentId: number, role: BranchRecord['role']): BranchRecord {
  const parent = branches[parentId];
  const id = parent.children.find((cid) => branches[cid].role === role);
  if (id === undefined) throw new Error(`父支 ${parentId} 下找不到 ${role} 子支`);
  return branches[id];
}

describe('菲涅尔物理（题面公式）', () => {
  it('正入射空气→n=1.5 单界面 R=0.04、T=0.96', () => {
    // d=(1,0)，界面法向朝入射介质 (-1,0)
    const r = fresnelSplit({ x: 1, y: 0 }, { x: -1, y: 0 }, 1, 1.5);
    expect(r.c).toBeCloseTo(1, 12);
    expect(r.tir).toBe(false);
    expect(r.r).toBeCloseTo(0.04, 10);
    expect(r.t).toBeCloseTo(0.96, 10);
    expect(r.transmittedDir!.x).toBeCloseTo(1, 12);
    expect(r.transmittedDir!.y).toBeCloseTo(0, 12);
    expect(r.reflectedDir.x).toBeCloseTo(-1, 12);
  });

  it('正入射玻璃→空气同样 R=0.04', () => {
    const r = fresnelSplit({ x: 1, y: 0 }, { x: -1, y: 0 }, 1.5, 1);
    expect(r.r).toBeCloseTo(0.04, 10);
    expect(r.t).toBeCloseTo(0.96, 10);
  });

  it('超过临界角时全反射 R=1 且无透射方向', () => {
    // 玻璃内 45° 命中水平界面：d=(cos45,-sin45)，法向朝上 (0,1)
    const d = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const r = fresnelSplit(d, { x: 0, y: 1 }, 1.5, 1);
    expect(r.k).toBeLessThan(0);
    expect(r.tir).toBe(true);
    expect(r.r).toBe(1);
    expect(r.t).toBe(0);
    expect(r.transmittedDir).toBeNull();
    // 反射方向 (cos45,+sin45)
    expect(r.reflectedDir.x).toBeCloseTo(Math.SQRT1_2, 12);
    expect(r.reflectedDir.y).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it('近掠入射（89°）R≈0.904，趋近 1', () => {
    const theta = (89 * Math.PI) / 180;
    const d = { x: Math.cos(theta), y: Math.sin(theta) };
    const r = fresnelSplit(d, { x: -1, y: 0 }, 1, 1.5);
    expect(r.r).toBeGreaterThan(0.9);
    expect(r.r).toBeLessThan(0.92);
  });

  it('理想镜反射：水平光打 45° 镜转 90°', () => {
    const out = mirrorReflect({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 });
    expect(out.x).toBeCloseTo(0, 12);
    expect(out.y).toBeCloseTo(1, 12);
  });
});

describe('几何求交', () => {
  it('射线取最近正距离交点并识别端点', () => {
    const h1 = raySegment({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 5, y: -1 }, { x: 5, y: 1 });
    expect(h1?.t).toBeCloseTo(5, 10);
    expect(h1?.atEndpoint).toBe(false);
    const h2 = raySegment({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 0 }, { x: 8, y: 0 });
    expect(h2?.atEndpoint).toBe(true);
    expect(raySegment({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 2 }, { x: 8, y: 2 })).toBeNull();
  });
});

describe('基准平板（题面给定数值）', () => {
  const scene = baselineSlabScene();

  it('单步分光两支功率和等于原支', () => {
    const { tracer } = runTrace(scene, { maxEvents: 1 });
    tracer.run(NOW, 1);
    const root = tracer.state.branches[0];
    expect(root.eventType).toBe('split');
    const sum = root.children.reduce((s, cid) => s + tracer.state.branches[cid].power, 0);
    expect(Math.abs(sum - 1)).toBeLessThanOrEqual(EPS);
    const refl = findChild(tracer.state.branches, 0, 'reflected');
    const tran = findChild(tracer.state.branches, 0, 'transmitted');
    expect(refl.power).toBeCloseTo(0.04, 10);
    expect(tran.power).toBeCloseTo(0.96, 10);
  });

  it('平板最早直透功率恰为 0.96²=0.9216', () => {
    const { tracer } = runTrace(scene);
    // root → transmitted（进入第一面）→ transmitted（穿出第二面）
    const in1 = findChild(tracer.state.branches, 0, 'transmitted');
    const through = findChild(tracer.state.branches, in1.id, 'transmitted');
    expect(through.power).toBeCloseTo(0.96 * 0.96, 10);
    expect(through.power).toBeCloseTo(0.9216, 10);
  });

  it('完整追迹后 U≈0、全部能量被两屏吸收且守恒差 ≤1e-8', () => {
    const { tracer } = runTrace(scene);
    // 前沿耗尽为 finished；若先满足 U≤ε 则标记 converged，二者皆为合法停止
    expect(['finished', 'converged']).toContain(tracer.state.stats.stopReason);
    const ledger = tracer.ledger();
    expect(ledger.remainingU).toBeLessThan(EPS);
    expect(ledger.escapePower).toBeLessThan(EPS);
    expect(Math.abs(ledger.detectedTotal - 1)).toBeLessThanOrEqual(EPS);
    expect(ledger.conservationGap).toBeLessThanOrEqual(EPS);
    const conservation = tracer.verifyConservation();
    expect(conservation.ok).toBe(true);
    const splits = tracer.verifySplitSums();
    expect(splits.ok).toBe(true);
    // 透射侧屏 A 收到的不少于最早直透，且板内往返给屏正贡献
    const screenA = ledger.screens.find((s) => s.label.includes('屏A'))!;
    expect(screenA.detected).toBeGreaterThan(0.9216);
    const screenB = ledger.screens.find((s) => s.label.includes('屏B'))!;
    expect(screenB.detected).toBeGreaterThan(0);
  });

  it('每个屏的区间为 [P, P+U]，未收敛时不得宣称达到精度', () => {
    const { tracer } = runTrace(scene, { maxEvents: 3, epsilon: 1e-12 });
    const ledger = tracer.ledger();
    expect(ledger.remainingU).toBeGreaterThan(1e-12);
    expect(ledger.converged).toBe(false);
    for (const s of ledger.screens) {
      expect(s.lower).toBeCloseTo(s.detected, 12);
      expect(s.upper - s.lower).toBeCloseTo(ledger.remainingU, 12);
    }
  });
});

describe('边界情形', () => {
  it('全反射：首事件 TIR，理想矩形内支路被持续困住，预算停下且 U 如实保留', () => {
    const scene = tirScene();
    const { tracer } = runTrace(scene, { maxEvents: 1_000 });
    const root = tracer.state.branches[0];
    expect(root.eventType).toBe('tir');
    expect(root.rRatio).toBe(1);
    expect(tracer.state.stats.tirEvents).toBeGreaterThan(100);
    const ledger = tracer.ledger();
    expect(tracer.state.stats.stopReason).toBe('budget');
    expect(Math.abs(ledger.remainingU - 1)).toBeLessThanOrEqual(EPS);
    expect(ledger.detectedTotal).toBe(0);
    expect(ledger.conservationGap).toBeLessThanOrEqual(EPS);
  });

  it('镜间循环：镜不耗能，只能预算停下，U=1', () => {
    const scene = mirrorLoopScene();
    const { tracer } = runTrace(scene, { maxEvents: 500 });
    expect(tracer.state.stats.stopReason).toBe('budget');
    expect(tracer.state.stats.mirrorEvents).toBe(500);
    const ledger = tracer.ledger();
    expect(Math.abs(ledger.remainingU - 1)).toBeLessThanOrEqual(EPS);
    expect(ledger.detectedTotal).toBe(0);
    expect(ledger.conservationGap).toBeLessThanOrEqual(EPS);
  });

  it('近掠入射场景首界面 R≈0.904', () => {
    const scene = grazingScene();
    const { tracer } = runTrace(scene, { maxEvents: 1 });
    tracer.run(NOW, 1);
    const root = tracer.state.branches[0];
    expect(root.eventType).toBe('split');
    expect(root.rRatio!).toBeGreaterThan(0.9);
  });

  it('交点未定：直指玻璃角点的根支暂停，功率整体计入未解决', () => {
    const scene = unresolvedCornerScene();
    const { tracer } = runTrace(scene);
    const root = tracer.state.branches[0];
    expect(root.status).toBe('unresolved');
    expect(root.reason).toContain('同刻');
    expect(root.children).toHaveLength(0);
    const ledger = tracer.ledger();
    expect(ledger.unresolvedPower).toBeCloseTo(1, 12);
    expect(ledger.remainingU).toBeCloseTo(1, 12);
    expect(ledger.converged).toBe(false);
    expect(ledger.conservationGap).toBeLessThanOrEqual(EPS);
  });

  it('块内发射：根支介质为玻璃，首事件即出界面分光', () => {
    const scene = insideEmitScene();
    expect(validateScene(scene).ok).toBe(true);
    const { tracer } = runTrace(scene, { maxEvents: 1 });
    tracer.run(NOW, 1);
    const root = tracer.state.branches[0];
    expect(root.mediumIn).not.toBeNull();
    expect(root.eventType).toBe('split');
    const tran = findChild(tracer.state.branches, 0, 'transmitted');
    expect(tran.mediumIn).toBeNull();
  });

  it('零功率支路不再排队：最终前沿为空且无 pending 死支', () => {
    const { tracer } = runTrace(baselineSlabScene());
    expect(tracer.state.frontier).toHaveLength(0);
    const pendingPower = tracer.ledger().pendingPower;
    expect(pendingPower).toBe(0);
    expect(tracer.state.branches.every((b) => b.status !== 'pending' || b.power > EPS)).toBe(true);
  });

  it('死支功率计入 U：前沿耗尽也不得对严格 ε 虚假宣称收敛', () => {
    const scene = multiBoardScene();
    const tight = Tracer.create(scene, sceneSignature(scene), 'power', 50_000, 1e-6, NOW);
    tight.run(NOW);
    const l = tight.ledger();
    expect(tight.state.frontier).toHaveLength(0);
    expect(l.deadPower).toBeGreaterThan(0);
    // 全部未追功率都来自死支
    expect(l.remainingU).toBeCloseTo(l.deadPower, 12);
    expect(l.converged).toBe(false);
    // 放宽 ε 后才允许称达到精度
    const loose = Tracer.create(scene, sceneSignature(scene), 'power', 50_000, 1e-3, NOW);
    loose.run(NOW);
    expect(loose.ledger().converged).toBe(true);
    // 每屏上界 = 已探测 + U
    for (const s of l.screens) {
      expect(s.upper - s.lower).toBeCloseTo(l.remainingU, 12);
    }
  });
});

describe('调度策略', () => {
  const scene = multiBoardScene();

  it('三种策略完整追迹的能量账一致且守恒', () => {
    const totals: number[] = [];
    for (const policy of ['power', 'dfs', 'bfs'] as const) {
      const { tracer } = runTrace(scene, { policy, maxEvents: 200_000 });
      const ledger = tracer.ledger();
      expect(ledger.conservationGap).toBeLessThanOrEqual(EPS);
      expect(tracer.verifySplitSums().ok).toBe(true);
      totals.push(ledger.detectedTotal);
    }
    expect(Math.abs(totals[0] - totals[1])).toBeLessThanOrEqual(EPS);
    expect(Math.abs(totals[1] - totals[2])).toBeLessThanOrEqual(EPS);
  });

  it('同事件预算下记录已探测、U、弹出数与峰值前沿（真实追迹数据）', () => {
    const rows = (['power', 'dfs', 'bfs'] as const).map((policy) => {
      const { tracer } = runTrace(scene, { policy, maxEvents: 200 });
      const l = tracer.ledger();
      return {
        policy,
        detected: l.detectedTotal,
        u: l.remainingU,
        popped: tracer.state.stats.branchesPopped,
        peak: tracer.state.stats.peakFrontier,
      };
    });
    for (const r of rows) {
      expect(r.popped).toBe(200);
      expect(r.peak).toBeGreaterThan(0);
      expect(r.detected + r.u).toBeLessThanOrEqual(1 + EPS);
    }
    // 功率优先的 U 不应高于深度优先（贪心收敛更快或持平）
    const powerRow = rows.find((r) => r.policy === 'power')!;
    const dfsRow = rows.find((r) => r.policy === 'dfs')!;
    expect(powerRow.u).toBeLessThanOrEqual(dfsRow.u + EPS);
  });
});

describe('取消 / 恢复 / 导出读回', () => {
  it('序列化恢复后继续同一次追踪，结果与一次跑完一致', () => {
    const scene = baselineSlabScene();
    const sig = sceneSignature(scene);
    const a = Tracer.create(scene, sig, 'power', 100_000, 1e-12, NOW);
    a.run(NOW, 7);
    const snapshot = structuredClone(a.state) as TraceState;
    const restored = Tracer.restore(snapshot);
    restored.run(NOW);
    const fresh = Tracer.create(scene, sig, 'power', 100_000, 1e-12, NOW);
    fresh.run(NOW);
    expect(restored.state.branches.length).toBe(fresh.state.branches.length);
    expect(restored.ledger().detectedTotal).toBeCloseTo(fresh.ledger().detectedTotal, 12);
    expect(restored.verifyConservation().ok).toBe(true);
  });

  it('导出 JSON 读回重算结果一致', () => {
    const scene = multiBoardScene();
    const sig = sceneSignature(scene);
    const settings = { policy: 'power' as const, maxEvents: 300, epsilon: 1e-12 };
    const { tracer } = runTrace(scene, settings);
    const bundle = buildExport(scene, settings, tracer.state, tracer.ledger(), NOW);
    const text = JSON.stringify(bundle);
    const parsed = parseExport(text);
    // 读回重算必须使用与原追踪相同的事件预算才有可比性
    const recomputed = recomputeFromExport(parsed, NOW, sig);
    expect(recomputed.state.sceneSignature).toBe(sig);
    const l1 = tracer.ledger();
    const l2 = recomputed.ledger();
    expect(l2.detectedTotal).toBeCloseTo(l1.detectedTotal, 12);
    expect(l2.escapePower).toBeCloseTo(l1.escapePower, 12);
    expect(recomputed.verifyConservation().ok).toBe(true);
  });
});

describe('装置校验', () => {
  it('全部内置场景合法', () => {
    for (const s of SCENARIOS) {
      const v = validateScene(s.build());
      expect(v.ok, v.errors.join('；')).toBe(true);
    }
  });

  it('玻璃接触/相交被拒', () => {
    const scene = structuredClone(baselineSlabScene());
    const orig = scene.devices.find((d) => d.kind === 'glass') as {
      id: string;
      rect: { x: number; y: number; w: number; h: number };
    };
    const g2 = structuredClone(orig);
    g2.id = 'g_copy';
    // 与原块在 x 方向重叠 5 个单位
    g2.rect = { x: orig.rect.x + orig.rect.w - 5, y: 200, w: 100, h: 200 };
    scene.devices.push({
      id: g2.id,
      kind: 'glass',
      label: '接触块',
      rect: g2.rect,
      ior: 1.5,
    });
    expect(validateScene(scene).ok).toBe(false);
  });

  it('屏穿玻璃、发射器在界面上均被拒', () => {
    const s1 = structuredClone(baselineSlabScene());
    const screen = s1.devices.find((d) => d.kind === 'screen' && d.label.includes('屏A'))! as {
      a: { x: number; y: number };
      b: { x: number; y: number };
    };
    // 水平屏横穿玻璃平板 x∈[420,540]
    screen.a = { x: 380, y: 350 };
    screen.b = { x: 580, y: 350 };
    expect(validateScene(s1).errors.join('；')).toContain('穿过玻璃');

    const s2 = structuredClone(baselineSlabScene());
    const em = s2.devices.find((d) => d.kind === 'emitter') as { origin: { x: number } };
    const g = s2.devices.find((d) => d.kind === 'glass') as { rect: { x: number } };
    em.origin.x = g.rect.x;
    expect(validateScene(s2).errors.join('；')).toContain('界面上');
  });

  it('折射率必须大于 1、ε 必须在 0..1', () => {
    const s = structuredClone(baselineSlabScene());
    const g = s.devices.find((d) => d.kind === 'glass') as { ior: number };
    g.ior = 1;
    expect(validateScene(s).ok).toBe(false);
    expect(() => Tracer.create(s, 'x', 'power', 10, 2, NOW)).toThrow();
    expect(() => Tracer.create(s, 'x', 'power', 10, -0.1, NOW)).toThrow();
  });
});

describe('确认 SVG', () => {
  it('导出包含装置与能量账文本的合法 SVG', async () => {
    const { buildConfirmationSvg } = await import('./export');
    const { tracer } = runTrace(multiBoardScene(), { maxEvents: 100 });
    const svg = buildConfirmationSvg(tracer.state, tracer.state.scene, tracer.ledger());
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('<svg');
    expect(svg).toContain('未追 U=');
    expect(svg).toContain('</svg>');
  });
});
