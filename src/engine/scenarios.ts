/**
 * 内置教学场景（虚构教具，无需真实设备）。
 * 坐标为数学坐标：x 向右、y 向上，单位任意；UI 渲染时再翻转 y 轴。
 */
import type { Device, EmitterDevice, GlassDevice, Scene, SegmentDevice } from './devices';
import { newId } from './devices';

let seq = 0;
function id(prefix: string): string {
  seq += 1;
  return `${prefix}${seq}`;
}

function mirror(label: string, ax: number, ay: number, bx: number, by: number): SegmentDevice {
  return { id: id('m'), kind: 'mirror', label, a: { x: ax, y: ay }, b: { x: bx, y: by } };
}

function screen(label: string, ax: number, ay: number, bx: number, by: number): SegmentDevice {
  return { id: id('s'), kind: 'screen', label, a: { x: ax, y: ay }, b: { x: bx, y: by } };
}

function glass(label: string, x: number, y: number, w: number, h: number, ior: number): GlassDevice {
  return { id: id('g'), kind: 'glass', label, rect: { x, y, w, h }, ior };
}

function emitter(ox: number, oy: number, angleDeg: number): EmitterDevice {
  return { id: id('e'), kind: 'emitter', label: '发射器', origin: { x: ox, y: oy }, angleDeg };
}

function scene(name: string, devices: Device[], w = 1000, h = 700): Scene {
  return {
    id: newId('scene'),
    name,
    viewport: { x: 0, y: 0, w, h },
    devices,
  };
}

/** 场景 1：正入射 n=1.5 平板 —— 单界面 R=0.04、最早直透 0.9216 的基准校验场 */
export function baselineSlabScene(): Scene {
  return scene('基准平板（正入射 n=1.5）', [
    emitter(80, 350, 0),
    glass('玻璃平板 n=1.5', 420, 200, 120, 300, 1.5),
    screen('屏A·透射侧', 850, 150, 850, 550),
    screen('屏B·反射侧', 40, 150, 40, 550),
  ]);
}

/** 场景 2：多块板 + 镜面 + 两屏，同事件预算下记录能量账与前沿指标 */
export function multiBoardScene(): Scene {
  return scene('多板双镜两屏', [
    emitter(70, 150, 12),
    glass('薄板 n=1.5', 280, 120, 80, 440, 1.5),
    glass('厚板 n=1.8', 560, 180, 100, 420, 1.8),
    mirror('顶镜 M1', 200, 620, 760, 620),
    mirror('右镜 M2', 880, 120, 880, 520),
    screen('屏S1·底部', 300, 60, 760, 60),
    screen('屏S2·左侧', 30, 250, 30, 520),
  ]);
}

/**
 * 场景 3：块内发射 + 全反射 —— 玻璃内 135° 方向命中水平界面，
 * 入射角 45° 超过临界角 arcsin(1/1.5)≈41.81°。理想矩形中 TIR 支路会被持续困住，
 * 只能靠事件预算停下，U 如实保留。
 */
export function tirScene(): Scene {
  return scene('块内发射与全反射', [
    emitter(700, 350, 135),
    glass('高折射率块 n=1.5', 200, 100, 600, 500, 1.5),
    screen('逸出接收屏·右', 900, 120, 900, 580),
    screen('反射接收屏·左', 60, 120, 60, 580),
  ]);
}

/** 场景 4：镜间无限循环 —— 理想镜不耗能，只能靠事件预算停下，U 恒为 1 */
export function mirrorLoopScene(): Scene {
  return scene('镜间循环（预算收敛演示）', [
    emitter(500, 350, 0),
    mirror('左镜', 300, 150, 300, 550),
    mirror('右镜', 700, 150, 700, 550),
    screen('旁观屏（光路不经此）', 200, 80, 800, 80),
  ]);
}

/**
 * 场景 5：近掠入射 —— 射线贴近竖直界面入射，相对界面法向入射角约 89°，R 趋近 1。
 * 发射器贴近界面放置，使近掠射线仍落在界面高度范围内。
 */
export function grazingScene(): Scene {
  return scene('近掠入射', [
    emitter(395, 220, 89),
    glass('掠射靶板 n=1.5', 400, 150, 160, 400, 1.5),
    screen('屏A·透射侧', 820, 120, 820, 580),
    screen('屏B·反射侧', 50, 120, 50, 580),
  ]);
}

/** 场景 6：块内正发射 —— 发射点严格位于玻璃内部，首事件为出界面 */
export function insideEmitScene(): Scene {
  return scene('玻璃块内发射', [
    emitter(500, 350, 0),
    glass('包裹发射器的玻璃 n=1.6', 350, 200, 320, 300, 1.6),
    screen('右侧接收屏', 850, 150, 850, 550),
    screen('左侧接收屏', 120, 150, 120, 550),
  ]);
}

/** 场景 7：射线直指玻璃角点 —— 同刻两条边，交点未定 */
export function unresolvedCornerScene(): Scene {
  // 从 (100,350) 指向角点 (400,550)：atan2(200,300)
  const angle = (Math.atan2(200, 300) * 180) / Math.PI;
  return scene('交点未定（玻璃角点）', [
    emitter(100, 350, angle),
    glass('角点靶块 n=1.5', 400, 200, 200, 350, 1.5),
    screen('后备屏', 850, 100, 850, 600),
  ]);
}

export interface ScenarioDef {
  key: string;
  title: string;
  description: string;
  build: () => Scene;
}

export const SCENARIOS: ScenarioDef[] = [
  {
    key: 'baseline',
    title: '基准平板',
    description: '正入射空气→n=1.5：单界面 R=0.04，平板最早直透功率 0.96²=0.9216',
    build: baselineSlabScene,
  },
  {
    key: 'multi',
    title: '多板双镜两屏',
    description: '多片玻璃来回分光，深度支路与弱支路并存，对比三种调度策略',
    build: multiBoardScene,
  },
  {
    key: 'tir',
    title: '全反射',
    description: '玻璃内 135° 方向命中水平界面，入射角 45° 超过临界角 41.81°，R=1',
    build: tirScene,
  },
  {
    key: 'loop',
    title: '镜间循环',
    description: '理想镜不吸收能量，支路无限往返，只能由事件预算停下并保留 U',
    build: mirrorLoopScene,
  },
  {
    key: 'grazing',
    title: '近掠入射',
    description: '约 89° 近掠入射角，菲涅尔反射率趋近 1（R≈0.90）',
    build: grazingScene,
  },
  {
    key: 'inside',
    title: '块内发射',
    description: '发射点位于玻璃闭矩形内部，首事件即出界面分光',
    build: insideEmitScene,
  },
  {
    key: 'unresolved',
    title: '交点未定',
    description: '射线直指玻璃角点，同刻命中两条边，支路暂停并计入未解决',
    build: unresolvedCornerScene,
  },
];
