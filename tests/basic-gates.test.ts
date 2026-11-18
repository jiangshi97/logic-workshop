// 基础元件：空节点（BUFFER 直通）与多位常量（CONSTN）——
// 内核/交互引擎等价、任意关卡可用（不受 allowed 解锁限制）、位宽与数值约束。
import { describe, it, expect } from 'vitest';
import { createCircuit, addGate, connect, validateCircuit } from '../src/model';
import { simulate, judge } from '../src/simulator';
import { compileCombinational } from '../src/combinationalEvaluator';
import { testInputs } from '../src/levels';

describe('basic components: BUFFER and CONSTN', () => {
  it('passes every lesson regardless of its allowed list', () => {
    // 第 1 关 allowed 为空（只有导线），第 2 关只有 NAND：基础元件仍可放置并通过完整校验。
    for (const level of [1, 2]) {
      let c = addGate(createCircuit(level), 'BUFFER', { x: 300, y: 160 }, 'buf');
      c = connect(c, 'A', 'out', 'buf', 'in');
      c = connect(c, 'buf', 'out', 'Y', 'in');
      expect(validateCircuit(c)).toEqual([]);
      const result = judge(c);
      expect(result.error).toBeUndefined();
      expect(result.passed).toBe(level === 1); // 第 2 关期望 NAND(A,B)，直通电路判负但没有结构错误。
    }
  });
  it('keeps kernel and DigitalJS identical for multi-bit buffers and constants', () => {
    // 第 12 关有 4 位输入 A 与输出 Y；Y = A XOR 9（9 来自多位常量，经空节点转接）。
    let c = addGate(createCircuit(12), 'BUFFER', { x: 300, y: 160 }, 'buf', {}, 4);
    c = addGate(c, 'CONSTN', { x: 300, y: 320 }, 'k', {}, 4);
    c = { ...c, nodes: c.nodes.map(n => n.id === 'k' ? { ...n, value: 9 } : n) };
    c = addGate(c, 'XOR', { x: 500, y: 240 }, 'x', {}, 4);
    c = connect(c, 'A', 'out', 'buf', 'in');
    c = connect(c, 'buf', 'out', 'x', 'a');
    c = connect(c, 'k', 'out', 'x', 'b');
    c = connect(c, 'x', 'out', 'Y', 'in');
    const kernel = compileCombinational(c)!;
    for (const inputs of testInputs(12)) {
      const expected = inputs.A ^ 9;
      expect(kernel(inputs).Y).toBe(expected);
      expect(simulate(c, inputs).values.Y).toBe(expected);
    }
  });
  it('propagates unknown inputs as X through a buffer', () => {
    let c = addGate(createCircuit(2), 'BUFFER', { x: 300, y: 160 }, 'buf');
    c = connect(c, 'A', 'out', 'buf', 'in');
    c = connect(c, 'buf', 'out', 'Y', 'in');
    expect(simulate(c, { A: 0, B: 0 }).values.Y).toBe(0);
    expect(simulate(c, { A: 1, B: 0 }).values.Y).toBe(1);
    const dangling = addGate(createCircuit(2), 'BUFFER', { x: 300, y: 160 }, 'buf');
    expect(simulate(dangling, { A: 1, B: 0 }).values.buf).toBe('X');
  });
  it('rejects constants outside the declared width', () => {
    const c = addGate(createCircuit(1), 'CONSTN', { x: 300, y: 160 }, 'k', {}, 4);
    const bad = { ...c, nodes: c.nodes.map(n => n.id === 'k' ? { ...n, value: 16 } : n) };
    expect(validateCircuit(bad)[0]).toMatch(/常量/);
    const good = { ...c, nodes: c.nodes.map(n => n.id === 'k' ? { ...n, value: 15 } : n) };
    expect(validateCircuit(good)).toEqual([]);
  });
});
