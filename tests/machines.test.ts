// 机器注册表：绑定解析、草稿识别与按机器筛选指令的汇编器行为。
import { expect, it } from 'vitest';
import { assemble, disassemble } from '../src/assembler';
import { canonicalMachineLibrary, machines, machineByKey, machineForLevel, machineKeyOf, programmingMachine, validateProgrammingMachine } from '../src/machines';
import { levels } from '../src/levels';

it('registers both machines and resolves every program level binding', () => {
  expect(machines.map(m => m.key)).toEqual(['computer-44', 'minirv-925']);
  for (const level of levels.filter(level => level.mode === 'program')) {
    // 基础编程关（45–56）绑定 computer-44，包内编程关（926–931）绑定 minirv-925。
    const expected = level.pack === 'useful-computer' ? 'minirv-925' : 'computer-44';
    expect(machineForLevel(level.id).key).toBe(expected);
    expect(machineKeyOf(programmingMachine(level.id))?.key).toBe(expected);
  }
  expect(machineByKey('computer-44').instructions).toHaveLength(10);
  expect(machineByKey('minirv-925').instructions).toHaveLength(17);
  expect(machineByKey('minirv-925').sourceLevel).toBe(925); // 包内 5 号经 packMachinesOf 翻译
  expect(machineByKey('minirv-925').isa!.key).toBe('isa-minirv');
  expect(machineByKey(undefined)).toBe(machines[0]);
  expect(() => machineByKey('computer-99')).toThrow(/未知计算机/);
  // 922/924/925 时序建造关经 sequential.machine 绑定 minirv 机器（指令参考表/架构面板展示用）；
  // 923 控制器是组合关（同 v1 第 40 关），没有 sequential 段，不绑定机器。
  for (const id of [922, 924, 925]) expect(levels.find(level => level.id === id)!.machine).toBe('minirv-925');
  expect(levels.find(level => level.id === 923)!.machine).toBeUndefined();
});

it('recognizes machine drafts but rejects modified wiring', () => {
  const library = canonicalMachineLibrary();
  const circuit = programmingMachine(45);
  expect(validateProgrammingMachine(circuit, library)).toEqual([]);
  const tampered = { ...circuit, wires: circuit.wires.slice(0, -1) };
  expect(validateProgrammingMachine(tampered, library)[0]).toMatch(/固定机器/);
  expect(machineKeyOf(tampered)).toBeUndefined();
});

it('treats authoring notes as cosmetic metadata that never breaks machine identity', () => {
  const library = canonicalMachineLibrary();
  const circuit = programmingMachine(45);
  const annotated = { ...circuit, nodes: circuit.nodes.map(n => ({ ...n, note: `备注：${n.id}` })) };
  expect(validateProgrammingMachine(annotated, library)).toEqual([]);
  expect(machineKeyOf(annotated)?.key).toBe('computer-44');
});

it('filters assembly and disassembly by machine instruction subsets', () => {
  const stub = { name: '测试机', instructions: ['NOP', 'HLT'] };
  expect(assemble('NOP\nHLT', stub).words).toEqual([0x0000, 0x9000]);
  expect(() => assemble('JMP 0', stub)).toThrow(/测试机不支持指令 JMP/);
  expect(disassemble([0x0000, 0x9000], stub)).toBe('NOP\nHLT');
  expect(() => disassemble([0x6000], stub)).toThrow(/超出测试机支持的指令集/);
});
