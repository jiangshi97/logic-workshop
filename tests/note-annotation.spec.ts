// 节点注释与命名冒烟：属性面板写入注释 → 画布出现便签条；清空注释 → 便签条消失。
// 基础元件冒烟：纯导线关也能放置空节点/多位常量，命名用于区分元件，固定端口不可命名。
import { test, expect, type Page } from '@playwright/test';

async function wire(page: Page, source: string, target: string, port = 'in') {
  await page.getByTestId(`port-${source}-out`).click();
  await page.getByTestId(`port-${target}-${port}`).click();
}

test('node annotations render on the canvas and clear back cleanly', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '点亮信号灯' })).toBeVisible();
  const node = page.locator('.react-flow__node[data-id="A"] .node-heading');
  await node.click();
  await page.getByRole('button', { name: '属性', exact: true }).click();
  const noteField = page.getByLabel('节点注释');
  await expect(noteField).toBeVisible({ timeout: 30_000 });
  await noteField.fill('被加数：拨动开关提供 0/1');
  await expect(page.getByTestId('node-note-A')).toHaveText('被加数：拨动开关提供 0/1');
  await noteField.fill('');
  await expect(page.getByTestId('node-note-A')).toHaveCount(0);
});

test('basic components work in wire-only lessons and nodes can be renamed', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '点亮信号灯' })).toBeVisible();
  // 第 1 关 allowed 为空：基础元件（空节点/多位常量）仍然可用；按 1 位放置与端口位宽一致。
  await page.getByRole('combobox', { name: '总线位宽' }).selectOption('1');
  await page.getByRole('button', { name: '添加 BUFFER', exact: true }).click();
  const buffer = await page.locator('[data-gate-id]').last().getAttribute('data-gate-id');
  if (!buffer) throw new Error('Missing placed buffer');
  await wire(page, 'A', buffer, 'in');
  await wire(page, buffer, 'Y');
  await page.getByRole('button', { name: '测试电路', exact: true }).click();
  await expect(page.getByTestId('test-feedback')).toContainText('全部通过');
  // 命名：空节点可以改名便于区分；关卡固定端口（INPUT A）不提供名称编辑。
  await page.locator(`.react-flow__node[data-id="${buffer}"] .node-heading`).click();
  await page.getByRole('button', { name: '属性', exact: true }).click();
  const nameField = page.getByLabel('节点名称');
  await expect(nameField).toBeVisible({ timeout: 30_000 });
  await nameField.fill('信号中继');
  await expect(page.locator(`.react-flow__node[data-id="${buffer}"] .node-heading`)).toContainText('信号中继');
  await page.locator('.react-flow__node[data-id="A"] .node-heading').click();
  await expect(page.getByLabel('节点注释')).toBeVisible();
  await expect(page.getByLabel('节点名称')).toHaveCount(0);
});

test('multi-bit constants expose width and value in the property panel', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '点亮信号灯' })).toBeVisible();
  await page.getByRole('button', { name: '添加 CONSTN', exact: true }).click();
  const constant = await page.locator('[data-gate-id]').last().getAttribute('data-gate-id');
  if (!constant) throw new Error('Missing placed constant');
  await page.locator(`.react-flow__node[data-id="${constant}"] .node-heading`).click();
  await page.getByRole('button', { name: '属性', exact: true }).click();
  await page.getByLabel('多位常量位宽').selectOption('1');
  await page.getByLabel('常量值').fill('1');
  await expect(page.locator(`.react-flow__node[data-id="${constant}"] .node-signal`)).toHaveText('1');
});
