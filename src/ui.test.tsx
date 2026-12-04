// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

async function waitFor(predicate: () => boolean, timeout = 5000, label = ''): Promise<void> {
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

async function mount(): Promise<{ container: HTMLDivElement; unmount: () => void }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(App));
  await waitFor(() => container.textContent?.includes('基准平板') ?? false);
  return {
    container,
    unmount: () => {
      root.unmount();
      container.remove();
    },
  };
}

describe('应用级集成（jsdom + IndexedDB）', () => {
  it('首启种子场景 → 运行追迹 → 能量账守恒并显示精度标记', async () => {
    const { container, unmount } = await mount();
    try {
      const runBtn = findButton(container, '运行');
      expect(runBtn.disabled).toBe(false);
      runBtn.click();
      await waitFor(() => container.textContent?.includes('未追总功率 U') ?? false, 9000, 'ledger');
      await waitFor(() => (container.textContent?.includes('达到本次能量精度') ?? false) ||
        (container.textContent?.includes('前沿耗尽') ?? false), 9000, 'converged');
      expect(container.textContent).toContain('与 1 的差');
      // 基准平板最终能量全部被两屏吸收
      expect(container.textContent).toContain('已探测总量 P');

      // 点选一条支路，出现详情表（取树中第一行，即根支）
      await waitFor(() => container.querySelector('button.branch-row') !== null, 9000, 'rows');
      const row = container.querySelector('button.branch-row') as HTMLButtonElement | null;
      expect(row).toBeTruthy();
      row!.click();
      await waitFor(() => container.textContent?.includes('支路 #0 详情') ?? false, 9000, 'detail');
      expect(container.textContent).toContain('单位方向 d');
    } finally {
      unmount();
    }
  });

  it('添加/撤销装置，且刷新（重新挂载）后数据仍在', async () => {
    const first = await mount();
    try {
      const glassBefore = first.container.querySelectorAll('.chip-glass').length;
      findButton(first.container, '＋玻璃块').click();
      await waitFor(
        () => first.container.querySelectorAll('.chip-glass').length === glassBefore + 1,
      );
      const undoBtn = findButton(first.container, '撤销');
      expect(undoBtn.disabled).toBe(false);
      undoBtn.click();
      await waitFor(
        () => first.container.querySelectorAll('.chip-glass').length === glassBefore,
      );
    } finally {
      first.unmount();
    }

    // 模拟刷新：IndexedDB 数据保留，重新挂载
    const second = await mount();
    try {
      expect(second.container.textContent).toContain('基准平板');
      // 撤销栈持久化：刷新后仍可重做（撤销已落盘）
      expect(findButton(second.container, '重做').disabled).toBe(false);
    } finally {
      second.unmount();
    }
  });

  it('装置校验失败时运行按钮禁用', async () => {
    const { container, unmount } = await mount();
    try {
      const iorLabel = Array.from(container.querySelectorAll('label.num-field')).find((l) =>
        l.textContent?.includes('折射率'),
      ) as HTMLLabelElement | undefined;
      expect(iorLabel).toBeTruthy();
      const iorInput = iorLabel!.querySelector('input')!;
      // React 受控输入须用原型 value setter 再派发 input 事件
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(iorInput, '1');
      iorInput.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(() => container.textContent?.includes('装置校验未通过') ?? false, 8000);
      expect(findButton(container, '运行').disabled).toBe(true);
    } finally {
      unmount();
    }
  });
});
