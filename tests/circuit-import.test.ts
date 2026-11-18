// 跨关卡电路导入（钩子 importCircuit 的纯逻辑核心 importCircuitIntoLevel）：
// 端口合并、端口变动降级为空节点、不可用门/组件丢弃、守卫与最终校验。
import { describe, it, expect } from 'vitest';
import { createCircuit } from '../src/model';
import { judge } from '../src/simulator';
import { importCircuitIntoLevel } from '../src/circuitImport';
import { referenceCircuit } from './fixtures';
import type { Circuit, ComponentLibrary, CircuitNode } from '../src/contracts';

/** 迷你反相组件 in[1] → NOT → out[1]，用于验证组件实例在导入时的保留/丢弃。 */
const inverterLibrary: ComponentLibrary = {
  'component-x@1': {
    id: 'component-x', version: 1, name: 'X',
    inputs: [{ id: 'in', label: 'in', bits: 1 }], outputs: [{ id: 'out', label: 'out', bits: 1 }],
    dependencies: [],
    graph: {
      nodes: [
        { id: 'in', type: 'INPUT', label: 'in', bits: 1, position: { x: 0, y: 0 } },
        { id: 'n', type: 'NOT', label: 'NOT', bits: 1, position: { x: 100, y: 0 } },
        { id: 'out', type: 'OUTPUT', label: 'out', bits: 1, position: { x: 200, y: 0 } },
      ],
      wires: [
        { id: 'w1', source: 'in', sourceHandle: 'out', target: 'n', targetHandle: 'a' },
        { id: 'w2', source: 'n', sourceHandle: 'out', target: 'out', targetHandle: 'in' },
      ],
    },
  },
};

const byLabel = (circuit: Circuit, label: string): CircuitNode[] => circuit.nodes.filter(n => n.label === label);

describe('importCircuitIntoLevel', () => {
  it('merges matching ports and keeps the rest of a finished half adder (15 → 16)', () => {
    const proof = referenceCircuit(15); // A,B → Sum,Carry；目标关是 A,B,Cin → Sum,Cout。
    const { circuit, report } = importCircuitIntoLevel(createCircuit(16), proof, {});
    expect(report).toMatchObject({ adaptedPorts: 1, droppedNodes: 0 }); // Carry 在目标关已更名 Cout。
    expect(report.nodes).toBe(proof.nodes.length - 3); // A/B/Sum 合并进固定端口，门与降级的 Carry 保留。
    expect(report.wires).toBe(proof.wires.length);
    // 新增端口 Cin 是固定输入，旧输出 Sum 的连线已接到固定 OUTPUT。
    expect(circuit.nodes.filter(n => n.type === 'INPUT').map(n => n.id)).toEqual(['A', 'B', 'Cin']);
    const judged = judge(circuit);
    expect(judged.error).toBeUndefined(); // 半加器当然判负，但电路结构完全合法。
    expect(judged.passed).toBe(false);
  });
  it('downgrades renamed or re-widthed ports into buffers (17 → 12)', () => {
    const proof = referenceCircuit(17); // A,B[2],Cin → Sum[2],Cout；目标关是 A,B[4],S → Y[4]。
    const { circuit, report } = importCircuitIntoLevel(createCircuit(12), proof, {});
    expect(report.adaptedPorts).toBe(5);
    expect(report.droppedNodes).toBe(0);
    expect(report.wires).toBe(proof.wires.length);
    const buffers = circuit.nodes.filter(n => n.type === 'BUFFER');
    expect(buffers.map(n => `${n.label}:${n.bits ?? 1}`).sort()).toEqual(['A:2', 'B:2', 'Cin:1', 'Cout:1', 'Sum:2']);
    // 固定端口原样保留：A/B 是 4 位，输出是 Y。
    expect(circuit.nodes.filter(n => n.type === 'INPUT').map(n => [n.id, n.bits])).toEqual([['A', 4], ['B', 4], ['S', 1]]);
    expect(circuit.nodes.filter(n => n.type === 'OUTPUT').map(n => [n.id, n.bits])).toEqual([['Y', 4]]);
    expect(judge(circuit).error).toBeUndefined();
  });
  it('drops gates the target level has not unlocked (4 → 2)', () => {
    const proof = referenceCircuit(4); // 用到 NOT；第 2 关只解锁 NAND。
    const { circuit, report } = importCircuitIntoLevel(createCircuit(2), proof, {});
    expect(report).toMatchObject({ adaptedPorts: 0, droppedNodes: 1, nodes: 1 });
    expect(circuit.nodes.filter(n => n.type === 'NOT')).toHaveLength(0);
    expect(circuit.nodes.filter(n => n.type === 'NAND')).toHaveLength(1);
    // 删掉 NOT 后，连到 Y 的导线一并消失。
    expect(circuit.wires.some(w => w.target === 'Y')).toBe(false);
  });
  it('keeps component instances when the target level allows their internals, drops them otherwise', () => {
    // 第 4 关解法里的 NOT 换成反相组件 X：Y = X(NAND(A,B))，判题仍然全过。
    const proof = referenceCircuit(4);
    const notNode = proof.nodes.find(n => n.type === 'NOT')!;
    const withComponent: Circuit = {
      ...proof,
      nodes: [
        ...proof.nodes.filter(n => n.id !== notNode.id),
        { id: 'cx', type: 'COMPONENT', label: 'X', componentKey: 'component-x@1', position: { x: 400, y: 100 } },
      ],
      wires: proof.wires.map(w => w.source === notNode.id
        ? { ...w, source: 'cx', sourceHandle: 'out' }
        : w.target === notNode.id ? { ...w, target: 'cx', targetHandle: 'in' } : w),
    };
    expect(judge(withComponent, inverterLibrary).passed).toBe(true);
    // 第 16 关解锁 NOT：组件（连同其内部电路）可用；第 2 关只有 NAND：组件按不可用丢弃。
    const kept = importCircuitIntoLevel(createCircuit(16), withComponent, inverterLibrary);
    expect(kept.report).toMatchObject({ adaptedPorts: 1, droppedNodes: 0 }); // 仅旧输出 Y 降级为空节点。
    expect(kept.circuit.nodes.some(n => n.type === 'COMPONENT')).toBe(true);
    const forbidden = importCircuitIntoLevel(createCircuit(2), withComponent, inverterLibrary);
    expect(forbidden.report.droppedNodes).toBe(1);
    expect(forbidden.circuit.nodes.some(n => n.type === 'COMPONENT')).toBe(false);
    const missing = importCircuitIntoLevel(createCircuit(16), withComponent, {});
    expect(missing.report.droppedNodes).toBe(1);
    expect(missing.circuit.nodes.some(n => n.type === 'COMPONENT')).toBe(false);
  });
  it('carries sequential proofs with their DFF (21 → 24)', () => {
    const { circuit, report } = importCircuitIntoLevel(createCircuit(24), referenceCircuit(21), {});
    expect(report.droppedNodes).toBe(0);
    expect(circuit.nodes.some(n => n.type === 'DFF')).toBe(true);
    expect(judge(circuit).error).toBeUndefined();
  });
  it('rejects self-import and programming targets', () => {
    const proof = referenceCircuit(4);
    expect(() => importCircuitIntoLevel(createCircuit(4), proof, {})).toThrow(/当前关卡/);
    expect(() => importCircuitIntoLevel(createCircuit(45), proof, {})).toThrow(/编程/);
  });
  it('bumps the draft revision so stale judgments are discarded', () => {
    const target = createCircuit(16);
    const { circuit } = importCircuitIntoLevel(target, referenceCircuit(15), {});
    expect(circuit.revision).toBe(target.revision + 1);
    expect(circuit.levelId).toBe(16);
  });
});
