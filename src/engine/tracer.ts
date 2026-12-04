/**
 * 光线追迹器。
 *
 * 规则（题面）：
 * - 每支光取“最近正距离”交界；统一容差 1e-8；
 * - 同刻多界面（含玻璃角点两条边）或命中线段端点 → 暂停该支，功率列入未解决 U，其他支继续；
 * - 起点保持真实交点，仅排除“刚离开同一面”的零距离自交，不移动光线跨过薄隙；
 * - 理想镜全反射，屏吸收，越过视野边界记逸出；
 * - 零功率支路不再排队；
 * - 单步分光后两支功率之和等于原支；总账 P(各屏) + 逸出 + U + 死支 = 1（误差 ≤ 1e-8）。
 *
 * 调度策略（开发者选择，README 解释代价）：
 * - power（默认）：每次弹出待追功率最大的支路，单位事件下降 U 最快（贪心），
 *   但峰值前沿可能很大，因为强支的弱兄弟会与其它强支并存；
 * - dfs：栈式深度优先，很快让一条深强支路到达探测屏，前沿驻留小，
 *   但能量收敛可能很慢——大量侧支被压在栈底；
 * - bfs：广度优先，最公平、峰值前沿最大，能量账下降最平稳但事件利用率低。
 */
import type { EmitterDevice, GlassDevice, Scene, SchedulePolicy, SegmentDevice } from './devices';
import { emitterDirection, getEmitter, mediumAtPoint } from './devices';
import type { Vec2 } from './math';
import { EPS } from './math';
import { rayRectEdges, raySegment, rayViewport, type RayEdgeHit, type RaySegHit } from './geometry';
import { AIR_IOR, fresnelSplit, mirrorReflect } from './physics';

export type EventType =
  | 'root'
  | 'split'
  | 'tir'
  | 'mirror'
  | 'screen'
  | 'escape'
  | 'unresolved';

export type BranchStatus = 'pending' | 'done' | 'unresolved' | 'dead';

export interface BranchRecord {
  id: number;
  parentId: number | null;
  /** root / reflected / transmitted / mirror / terminal */
  role: 'root' | 'reflected' | 'transmitted' | 'mirror' | 'terminal';
  start: Vec2;
  end: Vec2 | null;
  direction: Vec2;
  power: number;
  depth: number;
  /** 入射介质：玻璃 id 或 null（空气） */
  mediumIn: string | null;
  /** 离开/终止后介质 */
  mediumOut: string | null;
  status: BranchStatus;
  eventType: EventType | null;
  /** 未追/终止原因（未解决、预算、逸出、吸收） */
  reason: string | null;
  screenId: string | null;
  surfaceId: string | null;
  /** 刚离开的面，用于排除零距离自交 */
  sourceSurface: string | null;
  children: number[];
  // 分光物理量（仅 split/tir 有）
  c: number | null;
  eta: number | null;
  rRatio: number | null;
  tRatio: number | null;
  tir: boolean;
}

export interface ScreenLedger {
  screenId: string;
  label: string;
  detected: number;
  lower: number;
  upper: number;
  hits: number;
}

export interface EnergyLedger {
  screenPower: Record<string, number>;
  screenHits: Record<string, number>;
  detectedTotal: number;
  escapePower: number;
  unresolvedPower: number;
  pendingPower: number;
  /**
   * U = 待追 + 未解决 + 零功率死支。
   * 死支按统一容差 1e-8 不再排队，但其功率未被任何屏测得，故并入 U，
   * 保证每屏区间 [P, P+U] 的上界覆盖全部未测功率，绝不靠丢弃弱支宣称收敛。
   */
  remainingU: number;
  deadPower: number;
  conservationSum: number;
  conservationGap: number;
  converged: boolean;
  screens: ScreenLedger[];
}

export interface TraceStats {
  events: number;
  branchesCreated: number;
  branchesPopped: number;
  peakFrontier: number;
  splitEvents: number;
  tirEvents: number;
  mirrorEvents: number;
  unresolvedEvents: number;
  escapeEvents: number;
  screenEvents: number;
  stopReason: 'running' | 'finished' | 'budget' | 'converged';
}

export interface TraceState {
  version: 1;
  sceneId: string;
  sceneName: string;
  sceneSignature: string;
  policy: SchedulePolicy;
  maxEvents: number;
  epsilon: number;
  scene: Scene;
  branches: BranchRecord[];
  frontier: number[];
  stats: TraceStats;
  createdAt: number;
  updatedAt: number;
}

interface Candidate {
  t: number;
  point: Vec2;
  surfaceId: string;
  kind: 'glass' | 'mirror' | 'screen' | 'viewport';
  deviceId: string | null;
  edge?: RayEdgeHit;
  seg?: RaySegHit;
  glass?: GlassDevice;
}

export class Tracer {
  state: TraceState;

  private constructor(state: TraceState) {
    this.state = state;
  }

  static create(
    scene: Scene,
    signature: string,
    policy: SchedulePolicy,
    maxEvents: number,
    epsilon: number,
    now: number,
  ): Tracer {
    const emitter = getEmitter(scene);
    if (!emitter) throw new Error('缺少发射器');
    if (!(epsilon >= 0 && epsilon <= 1)) throw new Error('ε 必须在 0 到 1 之间');
    if (!Number.isInteger(maxEvents) || maxEvents <= 0) throw new Error('最大事件数必须为正整数');

    const glasses = scene.devices.filter((d): d is GlassDevice => d.kind === 'glass');
    const medium = mediumAtPoint(emitter.origin, glasses);
    const root: BranchRecord = {
      id: 0,
      parentId: null,
      role: 'root',
      start: { ...emitter.origin },
      end: null,
      direction: emitterDirection(emitter),
      power: 1,
      depth: 0,
      mediumIn: medium ? medium.id : null,
      mediumOut: medium ? medium.id : null,
      status: 'pending',
      eventType: 'root',
      reason: null,
      screenId: null,
      surfaceId: null,
      sourceSurface: null,
      children: [],
      c: null,
      eta: null,
      rRatio: null,
      tRatio: null,
      tir: false,
    };
    const state: TraceState = {
      version: 1,
      sceneId: scene.id,
      sceneName: scene.name,
      sceneSignature: signature,
      policy,
      maxEvents,
      epsilon,
      scene: structuredClone(scene),
      branches: [root],
      frontier: [0],
      stats: {
        events: 0,
        branchesCreated: 1,
        branchesPopped: 0,
        peakFrontier: 1,
        splitEvents: 0,
        tirEvents: 0,
        mirrorEvents: 0,
        unresolvedEvents: 0,
        escapeEvents: 0,
        screenEvents: 0,
        stopReason: 'running',
      },
      createdAt: now,
      updatedAt: now,
    };
    return new Tracer(state);
  }

  static restore(state: TraceState): Tracer {
    const t = new Tracer(structuredClone(state));
    if (t.state.policy === 'power') t.heapify();
    return t;
  }

  // ---------- 调度 ----------

  private heapify(): void {
    const f = this.state.frontier;
    const better = (a: number, b: number): boolean => {
      const pa = this.state.branches[a].power;
      const pb = this.state.branches[b].power;
      if (Math.abs(pa - pb) > EPS) return pa > pb;
      return a < b;
    };
    for (let i = (f.length >> 1) - 1; i >= 0; i--) {
      let cur = i;
      for (;;) {
        const l = cur * 2 + 1;
        const r = l + 1;
        let m = cur;
        if (l < f.length && better(f[l], f[m])) m = l;
        if (r < f.length && better(f[r], f[m])) m = r;
        if (m === cur) break;
        [f[cur], f[m]] = [f[m], f[cur]];
        cur = m;
      }
    }
  }

  private pushFrontier(id: number): void {
    const f = this.state.frontier;
    if (this.state.policy !== 'power') {
      f.push(id);
      return;
    }
    const better = (a: number, b: number): boolean => {
      const pa = this.state.branches[a].power;
      const pb = this.state.branches[b].power;
      if (Math.abs(pa - pb) > EPS) return pa > pb;
      return a < b;
    };
    f.push(id);
    let i = f.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!better(f[i], f[p])) break;
      [f[i], f[p]] = [f[p], f[i]];
      i = p;
    }
  }

  private popFrontier(): number {
    const f = this.state.frontier;
    if (this.state.policy === 'power') {
      const top = f[0];
      const last = f.pop()!;
      if (f.length > 0) {
        f[0] = last;
        const better = (a: number, b: number): boolean => {
          const pa = this.state.branches[a].power;
          const pb = this.state.branches[b].power;
          if (Math.abs(pa - pb) > EPS) return pa > pb;
          return a < b;
        };
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < f.length && better(f[l], f[m])) m = l;
          if (r < f.length && better(f[r], f[m])) m = r;
          if (m === i) break;
          [f[i], f[m]] = [f[m], f[i]];
          i = m;
        }
      }
      return top;
    }
    // dfs：栈顶；bfs：队首
    return this.state.policy === 'dfs' ? f.pop()! : f.shift()!;
  }

  // ---------- 主循环 ----------

  /** 处理一个事件；无前沿时返回 false */
  step(now: number): boolean {
    if (this.state.frontier.length === 0) {
      this.state.stats.stopReason = 'finished';
      return false;
    }
    const id = this.popFrontier();
    const branch = this.state.branches[id];
    if (branch.status !== 'pending') return this.state.frontier.length > 0;
    this.state.stats.branchesPopped += 1;
    this.state.stats.events += 1;

    const outcome = this.findNext(branch);
    this.applyOutcome(branch, outcome, now);

    this.state.stats.peakFrontier = Math.max(
      this.state.stats.peakFrontier,
      this.state.frontier.length,
    );
    this.state.updatedAt = now;
    return this.state.frontier.length > 0;
  }

  /**
   * 连续追迹。eventLimit 为本次允许新处理的事件数（总预算仍受 state.maxEvents 约束）。
   * 提前收敛（U ≤ ε）即停并标记 converged；预算用尽标记 budget。
   */
  run(now: number, eventLimit?: number): TraceStats {
    const budgetLeft = this.state.maxEvents - this.state.stats.events;
    const limit = Math.min(eventLimit ?? Number.POSITIVE_INFINITY, budgetLeft);
    let processed = 0;
    while (processed < limit && this.state.frontier.length > 0) {
      const before = this.state.stats.events;
      const alive = this.step(now);
      if (this.state.stats.events === before) break;
      processed += 1;
      const ledger = this.ledger();
      if (ledger.remainingU <= this.state.epsilon) {
        this.state.stats.stopReason = 'converged';
        return this.state.stats;
      }
      if (!alive) break;
    }
    if (this.state.frontier.length === 0) {
      this.state.stats.stopReason = 'finished';
    } else if (this.state.stats.events >= this.state.maxEvents) {
      this.state.stats.stopReason = 'budget';
    } else {
      this.state.stats.stopReason = 'running';
    }
    return this.state.stats;
  }

  // ---------- 求交 ----------

  private devices(): {
    glasses: GlassDevice[];
    segments: SegmentDevice[];
    emitter: EmitterDevice;
  } {
    const devices = this.state.scene.devices;
    return {
      glasses: devices.filter((d): d is GlassDevice => d.kind === 'glass'),
      segments: devices.filter(
        (d): d is SegmentDevice => d.kind === 'mirror' || d.kind === 'screen',
      ),
      emitter: getEmitter(this.state.scene)!,
    };
  }

  private findNext(branch: BranchRecord):
    | { type: 'candidate'; candidates: Candidate[] }
    | { type: 'unresolved'; point: Vec2; reason: string } {
    const { glasses, segments } = this.devices();
    const candidates: Candidate[] = [];
    const zeroForeign: Candidate[] = [];

    for (const g of glasses) {
      for (const edge of rayRectEdges(branch.start, branch.direction, g.rect)) {
        const surfaceId = `glass:${g.id}:${edge.edgeIndex}`;
        if (edge.t <= EPS) {
          if (surfaceId !== branch.sourceSurface) zeroForeign.push({
            t: edge.t, point: edge.point, surfaceId, kind: 'glass',
            deviceId: g.id, edge, glass: g,
          });
          continue;
        }
        candidates.push({
          t: edge.t, point: edge.point, surfaceId, kind: 'glass',
          deviceId: g.id, edge, glass: g,
        });
      }
    }

    for (const s of segments) {
      const hit = raySegment(branch.start, branch.direction, s.a, s.b);
      if (!hit) continue;
      const surfaceId = `seg:${s.id}`;
      if (hit.t <= EPS) {
        if (surfaceId !== branch.sourceSurface) {
          zeroForeign.push({
            t: hit.t, point: hit.point, surfaceId,
            kind: s.kind === 'mirror' ? 'mirror' : 'screen',
            deviceId: s.id, seg: hit,
          });
        }
        continue;
      }
      candidates.push({
        t: hit.t, point: hit.point, surfaceId,
        kind: s.kind === 'mirror' ? 'mirror' : 'screen',
        deviceId: s.id, seg: hit,
      });
    }

    const vp = rayViewport(branch.start, branch.direction, this.state.scene.viewport);
    if (vp.t > EPS) {
      candidates.push({
        t: vp.t, point: vp.point, surfaceId: 'viewport',
        kind: 'viewport', deviceId: null, edge: vp,
      });
    }

    if (zeroForeign.length > 0) {
      return {
        type: 'unresolved',
        point: { ...branch.start },
        reason: `起点零距离接触其他界面 ${zeroForeign.map((c) => c.surfaceId).join('、')}，交点未定`,
      };
    }

    if (candidates.length === 0) {
      return {
        type: 'unresolved',
        point: { ...branch.start },
        reason: '射线在视野内未找到任何交界且未抵达视野边界（几何异常）',
      };
    }

    candidates.sort((a, b) => a.t - b.t);
    const tMin = candidates[0].t;
    if (!Number.isFinite(tMin)) {
      return {
        type: 'unresolved',
        point: { ...branch.start },
        reason: '求交距离出现非有限值，交点未定',
      };
    }
    const tied = candidates.filter((c) => Math.abs(c.t - tMin) <= EPS);
    if (tied.length < 1) {
      return {
        type: 'unresolved',
        point: { ...branch.start },
        reason: '最近交点筛选为空，交点未定',
      };
    }
    if (tied.length > 1) {
      return {
        type: 'unresolved',
        point: { ...tied[0].point },
        reason: `同刻命中多个界面 ${tied.map((c) => c.surfaceId).join('、')}，交点未定`,
      };
    }
    const only = tied[0];
    if ((only.kind === 'mirror' || only.kind === 'screen') && only.seg?.atEndpoint) {
      return {
        type: 'unresolved',
        point: { ...only.point },
        reason: `命中线段 ${only.surfaceId} 端点，交点未定`,
      };
    }
    return { type: 'candidate', candidates: [only] };
  }

  // ---------- 事件应用 ----------

  private applyOutcome(
    branch: BranchRecord,
    outcome: ReturnType<Tracer['findNext']>,
    now: number,
  ): void {
    if (outcome.type === 'unresolved') {
      branch.end = outcome.point;
      branch.status = 'unresolved';
      branch.eventType = 'unresolved';
      branch.reason = outcome.reason;
      this.state.stats.unresolvedEvents += 1;
      return;
    }

    const hit = outcome.candidates[0];
    branch.end = { ...hit.point };

    if (hit.kind === 'viewport') {
      branch.status = 'done';
      branch.eventType = 'escape';
      branch.reason = '越过视野边界，记为逸出';
      branch.mediumOut = branch.mediumIn;
      this.state.stats.escapeEvents += 1;
      return;
    }

    if (hit.kind === 'screen') {
      branch.status = 'done';
      branch.eventType = 'screen';
      branch.screenId = hit.deviceId;
      branch.surfaceId = hit.surfaceId;
      branch.reason = `被探测屏 ${this.deviceLabel(hit.deviceId)} 吸收`;
      branch.mediumOut = branch.mediumIn;
      this.state.stats.screenEvents += 1;
      return;
    }

    if (hit.kind === 'mirror') {
      const mirror = this.state.scene.devices.find((d) => d.id === hit.deviceId) as SegmentDevice;
      const dir = mirrorReflect(branch.direction, mirror.a, mirror.b);
      branch.status = 'done';
      branch.eventType = 'mirror';
      branch.surfaceId = hit.surfaceId;
      branch.reason = `理想镜 ${mirror.label} 全反射`;
      branch.mediumOut = branch.mediumIn;
      this.state.stats.mirrorEvents += 1;
      const child = this.spawnChild(branch, {
        role: 'mirror',
        point: hit.point,
        direction: dir,
        power: branch.power,
        mediumIn: branch.mediumIn,
        mediumOut: branch.mediumIn,
        sourceSurface: hit.surfaceId,
        eventType: null,
      }, now);
      branch.children.push(child.id);
      return;
    }

    // 玻璃界面
    const glass = hit.glass!;
    const outward = hit.edge!.outwardNormal;
    const dotDN = branch.direction.x * outward.x + branch.direction.y * outward.y;
    let nIn: number;
    let nOut: number;
    let normal: Vec2;
    let entering: boolean;
    if (dotDN < -EPS) {
      // 入射方向指向玻璃内部：空气 → 玻璃，法向朝外即朝向入射介质
      entering = true;
      nIn = AIR_IOR;
      nOut = glass.ior;
      normal = { ...outward };
      if (branch.mediumIn !== null) {
        this.markUnresolved(branch, hit.point, `进入玻璃 ${glass.label} 时当前介质不是空气（介质状态异常）`);
        return;
      }
    } else if (dotDN > EPS) {
      entering = false;
      nIn = glass.ior;
      nOut = AIR_IOR;
      normal = { x: -outward.x, y: -outward.y };
      if (branch.mediumIn !== glass.id) {
        this.markUnresolved(branch, hit.point, `离开玻璃 ${glass.label} 时当前介质与该块不符（介质状态异常）`);
        return;
      }
    } else {
      this.markUnresolved(branch, hit.point, `光线与玻璃 ${glass.label} 界面平行，交点未定`);
      return;
    }

    const phys = fresnelSplit(branch.direction, normal, nIn, nOut);
    branch.surfaceId = hit.surfaceId;
    branch.c = phys.c;
    branch.eta = phys.eta;
    branch.tir = phys.tir;

    const nextMedium = entering ? glass.id : null;

    if (phys.tir) {
      branch.status = 'done';
      branch.eventType = 'tir';
      branch.rRatio = 1;
      branch.tRatio = 0;
      branch.reason = `玻璃 ${glass.label} 界面全反射（k=${phys.k.toExponential(3)} < 0）`;
      branch.mediumOut = branch.mediumIn;
      this.state.stats.tirEvents += 1;
      const child = this.spawnChild(branch, {
        role: 'reflected',
        point: hit.point,
        direction: phys.reflectedDir,
        power: branch.power,
        mediumIn: branch.mediumIn,
        mediumOut: branch.mediumIn,
        sourceSurface: hit.surfaceId,
        eventType: null,
      }, now);
      branch.children.push(child.id);
      return;
    }

    // 普通分光：反射支 + 透射支，功率和严格等于原支（R+T=1）
    const pRefl = branch.power * phys.r;
    const pTran = branch.power * phys.t;
    branch.status = 'done';
    branch.eventType = 'split';
    branch.rRatio = phys.r;
    branch.tRatio = phys.t;
    branch.reason = `玻璃 ${glass.label} 界面菲涅尔分光（R=${phys.r.toFixed(6)}, T=${phys.t.toFixed(6)}）`;
    branch.mediumOut = nextMedium;
    this.state.stats.splitEvents += 1;

    const refl = this.spawnChild(branch, {
      role: 'reflected',
      point: hit.point,
      direction: phys.reflectedDir,
      power: pRefl,
      mediumIn: branch.mediumIn,
      mediumOut: branch.mediumIn,
      sourceSurface: hit.surfaceId,
      eventType: null,
    }, now);
    const tran = this.spawnChild(branch, {
      role: 'transmitted',
      point: hit.point,
      direction: phys.transmittedDir!,
      power: pTran,
      mediumIn: nextMedium,
      mediumOut: nextMedium,
      sourceSurface: hit.surfaceId,
      eventType: null,
    }, now);
    branch.children.push(refl.id, tran.id);
  }

  private markUnresolved(branch: BranchRecord, point: Vec2, reason: string): void {
    branch.end = { ...point };
    branch.status = 'unresolved';
    branch.eventType = 'unresolved';
    branch.reason = reason;
    this.state.stats.unresolvedEvents += 1;
  }

  private spawnChild(
    parent: BranchRecord,
    spec: {
      role: BranchRecord['role'];
      point: Vec2;
      direction: Vec2;
      power: number;
      mediumIn: string | null;
      mediumOut: string | null;
      sourceSurface: string | null;
      eventType: EventType | null;
    },
    now: number,
  ): BranchRecord {
    const id = this.state.branches.length;
    const child: BranchRecord = {
      id,
      parentId: parent.id,
      role: spec.role,
      start: { ...spec.point },
      end: null,
      direction: { ...spec.direction },
      power: spec.power,
      depth: parent.depth + 1,
      mediumIn: spec.mediumIn,
      mediumOut: spec.mediumOut,
      status: 'pending',
      eventType: spec.eventType,
      reason: null,
      screenId: null,
      surfaceId: null,
      sourceSurface: spec.sourceSurface,
      children: [],
      c: null,
      eta: null,
      rRatio: null,
      tRatio: null,
      tir: false,
    };
    this.state.branches.push(child);
    this.state.stats.branchesCreated += 1;
    if (spec.power > EPS) {
      child.status = 'pending';
      this.pushFrontier(id);
    } else {
      // 零功率支路不再排队
      child.status = 'dead';
      child.reason = '功率低于容差 1e-8，零功率支路不再排队';
    }
    this.state.updatedAt = now;
    return child;
  }

  private deviceLabel(id: string | null): string {
    if (!id) return '?';
    return this.state.scene.devices.find((d) => d.id === id)?.label ?? id;
  }

  // ---------- 能量账 ----------

  ledger(): EnergyLedger {
    const screenPower: Record<string, number> = {};
    const screenHits: Record<string, number> = {};
    let escapePower = 0;
    let unresolvedPower = 0;
    let pendingPower = 0;
    let deadPower = 0;

    for (const b of this.state.branches) {
      if (b.status === 'done' && b.eventType === 'screen') {
        screenPower[b.screenId!] = (screenPower[b.screenId!] ?? 0) + b.power;
        screenHits[b.screenId!] = (screenHits[b.screenId!] ?? 0) + 1;
      } else if (b.status === 'done' && b.eventType === 'escape') {
        escapePower += b.power;
      } else if (b.status === 'unresolved') {
        unresolvedPower += b.power;
      } else if (b.status === 'pending') {
        pendingPower += b.power;
      } else if (b.status === 'dead') {
        deadPower += b.power;
      }
    }

    const remainingU = pendingPower + unresolvedPower + deadPower;
    const detectedTotal = Object.values(screenPower).reduce((s, v) => s + v, 0);
    // 恒等式：已探测 + 逸出 + 未追 U（含按 1e-8 规则不排队的零功率死支）= 1
    const conservationSum = detectedTotal + escapePower + remainingU;
    const conservationGap = Math.abs(conservationSum - 1);

    const screens: ScreenLedger[] = this.state.scene.devices
      .filter((d): d is SegmentDevice => d.kind === 'screen')
      .map((s) => {
        const p = screenPower[s.id] ?? 0;
        return {
          screenId: s.id,
          label: s.label,
          detected: p,
          hits: screenHits[s.id] ?? 0,
          lower: p,
          upper: p + remainingU,
        };
      });

    return {
      screenPower,
      screenHits,
      detectedTotal,
      escapePower,
      unresolvedPower,
      pendingPower,
      remainingU,
      deadPower,
      conservationSum,
      conservationGap,
      converged: remainingU <= this.state.epsilon + EPS,
      screens,
    };
  }

  /** 守恒断言：题面要求始终 ≤ 1e-8 */
  verifyConservation(): { ok: boolean; gap: number; sum: number } {
    const l = this.ledger();
    return { ok: l.conservationGap <= EPS, gap: l.conservationGap, sum: l.conservationSum };
  }

  /** 单步分光守恒：每个 split 事件两支功率和等于原支 */
  verifySplitSums(): { ok: boolean; worst: number; bad: number[] } {
    let worst = 0;
    const bad: number[] = [];
    for (const b of this.state.branches) {
      if (b.eventType !== 'split') continue;
      const sum = b.children.reduce((s, cid) => s + this.state.branches[cid].power, 0);
      const gap = Math.abs(sum - b.power);
      worst = Math.max(worst, gap);
      if (gap > EPS) bad.push(b.id);
    }
    return { ok: bad.length === 0, worst, bad };
  }
}
