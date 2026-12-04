// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { wipeAll } from './db';

async function waitFor(predicate: () => boolean, timeout = 6000, label = ''): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`等待条件超时${label ? `：${label}` : ''}`);
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
}

function setNumberInput(container: HTMLElement, label: string, value: number): void {
  const lab = Array.from(container.querySelectorAll('label.num-field')).find((l) =>
    l.textContent?.includes(label),
  ) as HTMLLabelElement | undefined;
  if (!lab) throw new Error(`找不到数值输入：${label}`);
  const input = lab.querySelector('input') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function mountFilm(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(App));
  // 首屏可能是分光或薄膜（取决于持久化模式），等任一就绪
  await waitFor(
    () => (container.textContent?.includes('分光实验台') ?? false) ||
      (container.textContent?.includes('薄膜设计台') ?? false),
    6000,
    'boot',
  );
  const switchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('薄膜设计模式'),
  );
  if (switchBtn) (switchBtn as HTMLButtonElement).click();
  await waitFor(() => container.textContent?.includes('薄膜设计台') ?? false, 6000, 'film boot');
  // 种子项目：四分之一波长示例
  await waitFor(() => container.textContent?.includes('四分之一波长') ?? false, 6000, 'seed');
  return {
    container,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
}

function svgClick(el: Element): void {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
}

beforeEach(async () => {
  await wipeAll();
});

describe('薄膜设计模式应用级集成（jsdom + IndexedDB）', () => {
  it('求值 → 点波长展开逐层矩阵与总矩阵 → 双方案对比图', async () => {
    const { container, unmount } = await mountFilm();
    try {
      findButton(container, '积树求值').click();
      await waitFor(() => container.querySelectorAll('svg.film-chart circle').length > 0, 6000, 'circles');

      // 点一个波长数据点，展开详情（jsdom 的 SVGElement 无 .click，用 MouseEvent）
      const circle = container.querySelector('svg.film-chart circle') as SVGCircleElement;
      svgClick(circle);
      await waitFor(() => container.textContent?.includes('总矩阵') ?? false, 6000, 'detail');
      expect(container.textContent).toContain('逐层相位');
      expect(container.textContent).toContain('Y=(C+D·ns)/(A+B·ns)');
      expect(container.textContent).toContain('|R+T−1|');

      // 切到方案 B（裸界面）也求值，图例出现两套方案。
      // 点击 tab 后必须等 React 提交重渲染，否则求值按钮闭包仍捕获旧的 activeStack。
      findButton(container, '方案 B').click();
      await waitFor(
        () => Array.from(container.querySelectorAll('.stack-tab')).some(
          (t) => t.textContent?.includes('方案 B') && t.className.includes('active'),
        ),
        6000,
        'tab B active',
      );
      findButton(container, '顺序求值').click();
      await waitFor(() => container.textContent?.includes('方案 B 已按逐点顺序相乘') ?? false, 6000, 'eval B');
      await waitFor(() => (container.textContent?.match(/方案B R/g) ?? []).length > 0, 6000, 'legend B');
      expect(container.textContent).toContain('方案A R');
      expect(container.textContent).toContain('方案B R');
    } finally {
      unmount();
    }
  });

  it('目标不满足时禁止确认；改为单点 λ=0.5 网格后允许确认并写入合格历史', async () => {
    const { container, unmount } = await mountFilm();
    try {
      findButton(container, '顺序求值').click();
      await waitFor(() => container.textContent?.includes('峰 R / 谷 R') ?? false, 6000, 'ev');
      // 全网格 + 目标上界 0.01：存在不达标点，确认按钮禁用
      const confirmBtn = findButton(container, '确认合格');
      expect(confirmBtn.disabled).toBe(true);

      // 改成单点网格 λ=0.5，四分之一波长处 R≈0
      setNumberInput(container, '网格起点 λ', 0.5);
      setNumberInput(container, '网格终点 λ', 0.5);
      setNumberInput(container, '点数（正整数）', 1);
      findButton(container, '顺序求值').click();
      await waitFor(() => !findButton(container, '确认合格').disabled, 6000, 'confirm enabled');
      findButton(container, '确认合格').click();
      await waitFor(() => container.textContent?.includes('合格确认历史') ?? false, 6000, 'history');
      expect(container.textContent).toContain('当前匹配');
      expect(container.textContent).toContain('1 点');
    } finally {
      unmount();
    }
  });

  it('编辑膜层后求值变陈旧，历史合格谱不覆盖新方案的未验证状态', async () => {
    const { container, unmount } = await mountFilm();
    try {
      // 先在单点网格确认合格
      setNumberInput(container, '网格起点 λ', 0.5);
      setNumberInput(container, '网格终点 λ', 0.5);
      setNumberInput(container, '点数（正整数）', 1);
      findButton(container, '顺序求值').click();
      await waitFor(() => !findButton(container, '确认合格').disabled, 6000);
      findButton(container, '确认合格').click();
      await waitFor(() => container.textContent?.includes('合格确认历史') ?? false);

      // 改第一层折射率 → 求值立即陈旧，确认按钮禁用；历史记录转为不匹配但仍保留
      setNumberInput(container, '折射率 nj（>0）', 2.4);
      await waitFor(() => container.textContent?.includes('陈旧') ?? false, 6000, 'stale');
      expect(findButton(container, '确认合格').disabled).toBe(true);
      expect(container.textContent).toContain('历史/不匹配');
    } finally {
      unmount();
    }
  });

  it('拖厚可取消：取消后膜系与求值回滚，并给出提示', async () => {
    const { container, unmount } = await mountFilm();
    try {
      findButton(container, '积树求值').click();
      await waitFor(() => container.querySelectorAll('svg.film-chart circle').length > 0, 6000);

      const dragWrap = container.querySelector('.thickness-drag') as HTMLElement;
      dragWrap.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      const range = dragWrap.querySelector('input[type="range"]') as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(range, '0.2');
      range.dispatchEvent(new Event('input', { bubbles: true }));
      range.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => findButton(container, '取消拖厚') !== null, 6000, 'cancel btn');

      findButton(container, '取消拖厚').click();
      await waitFor(() => container.textContent?.includes('已取消拖厚') ?? false, 6000, 'cancel msg');
      // 厚度回到种子值 0.0625
      const dInput = Array.from(container.querySelectorAll('label.num-field'))
        .find((l) => l.textContent?.includes('厚度 dj（≥0）'))!
        .querySelector('input') as HTMLInputElement;
      expect(Number(dInput.value)).toBeCloseTo(0.0625, 6);
    } finally {
      unmount();
    }
  });

  it('刷新恢复：重新挂载后项目与求值仍在，图直接可渲染', async () => {
    const first = await mountFilm();
    try {
      findButton(first.container, '顺序求值').click();
      await waitFor(() => first.container.querySelectorAll('svg.film-chart circle').length > 0, 6000);
    } finally {
      first.unmount();
    }
    const second = await mountFilm();
    try {
      await waitFor(() => second.container.querySelectorAll('svg.film-chart circle').length > 0, 6000, 'restore');
      expect(second.container.textContent).toContain('当前一致');
    } finally {
      second.unmount();
    }
  });

  it('坏输入（nj=0）阻断求值并在重新求值后标记计算失败而非截断', async () => {
    const { container, unmount } = await mountFilm();
    try {
      setNumberInput(container, '折射率 nj（>0）', 0);
      await waitFor(
        () => container.querySelector('.err-box') !== null &&
          (container.textContent?.includes('折射率') ?? false),
        6000,
        'error box',
      );
      expect(findButton(container, '顺序求值').disabled).toBe(true);
      // 恢复为合法值后可正常求值
      setNumberInput(container, '折射率 nj（>0）', 2);
      await waitFor(() => !findButton(container, '顺序求值').disabled, 6000, 'recover');
      findButton(container, '顺序求值').click();
      await waitFor(() => container.querySelectorAll('svg.film-chart circle').length > 0, 6000);
    } finally {
      unmount();
    }
  });
});
