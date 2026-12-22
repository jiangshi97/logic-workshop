// minirv 整机的门级对拍：真实门电路（machine.ts 的 wholeMachine，经 compileSequential 编译）
// 对照本文件内独立实现的 ISA 语义 oracle——每条助记符一个微程序，另钉分支偏移边界、
// JALR 目标与链接值、x0 写丢弃、§4 非法探针（Halt+Fault 无副作用）与 §6 示例程序。
// oracle 只复用 minirvIsa.decode（其本身已被 isa-minirv.test.ts 的全 65536 字扫描钉死）。
import { describe, expect, it } from 'vitest';
import { compileSequential } from '../src/sequentialEvaluator';
import { minirvMachine } from '../content/packs/useful-computer/machine';
import { minirvIsa } from '../content/packs/useful-computer/isa-minirv';
import type { CircuitGraph, ComponentLibrary, Signal } from '../src/contracts';

/** 独立语义 oracle：一条指令的效果（mod 256，x0 写丢弃，非法→停机+故障无副作用）。 */
interface OracleState { pc: number; x: number[]; ram: number[]; out: number[]; halt: boolean; fault: boolean }
function oracleStep(state: OracleState) {
  const decoded = minirvIsa.decode(state.pc < 256 ? programWords[state.pc] : 0);
  if (!decoded.valid) { state.halt = state.fault = true; return; }
  const rd = decoded.param >> 2, rs1 = decoded.param & 3;
  const write = (value: number) => { if (rd !== 0) state.x[rd] = value & 255; };
  const signed = (value: number, bits: number): number => value >= 2 ** (bits - 1) ? value - 2 ** bits : value;
  let jump: number | undefined;
  switch (decoded.name) {
    case 'ADD': write(state.x[rs1] + state.x[decoded.imm]); break;   // rrr 的 imm = rs2 寄存器编号
    case 'SUB': write(state.x[rs1] - state.x[decoded.imm]); break;
    case 'XOR': write(state.x[rs1] ^ state.x[decoded.imm]); break;
    case 'OR': write(state.x[rs1] | state.x[decoded.imm]); break;
    case 'AND': write(state.x[rs1] & state.x[decoded.imm]); break;
    case 'NOT': write(~state.x[rs1]); break;
    case 'ADDI': write(state.x[rs1] + decoded.imm); break;
    case 'LB': write(state.ram[(state.x[rs1] + decoded.imm) & 255]); break;
    case 'SB': state.ram[(state.x[rs1] + decoded.imm) & 255] = state.x[rd]; break;  // rs2 在 F1
    case 'BEQ': if (state.x[rs1] === state.x[rd]) jump = (state.pc + signed(decoded.imm, 6)) & 255; break;
    case 'BNE': if (state.x[rs1] !== state.x[rd]) jump = (state.pc + signed(decoded.imm, 6)) & 255; break;
    case 'BLTU': if (state.x[rs1] < state.x[rd]) jump = (state.pc + signed(decoded.imm, 6)) & 255; break;
    case 'BGEU': if (state.x[rs1] >= state.x[rd]) jump = (state.pc + signed(decoded.imm, 6)) & 255; break;
    case 'JALR': { const link = (state.pc + 1) & 255; write(link); jump = (state.x[rs1] + decoded.imm) & 255; break; }
    case 'JAL': { const link = (state.pc + 1) & 255; if (decoded.param !== 0) state.x[decoded.param] = link;   // jump 的 param 就是 rd
      jump = (state.pc + signed(decoded.imm, 8)) & 255; break; }
    case 'OUT': state.out.push(state.x[decoded.param]); break;                                              // out 的 param 就是 rs
    case 'HLT': state.halt = true; break;
  }
  state.pc = jump ?? (state.pc + 1) & 255;
}

// oracleStep 需要 ROM 字；runPair 先汇编再同时驱动两侧。
let programWords: number[] = [];

/** 对拍一台机器：同一段汇编 + 初始 RAM，跑真实门电路与 oracle，比对全终态与 OUT 事件序列。 */
function runPair(source: string, ram: Record<number, number> = {}, maxInstructions = 200) {
  const words = minirvIsa.assemble(source).words;
  programWords = words;
  // —— 门级侧：整机图 + 程序字 + 初始 RAM，三相位推进到停机 ——
  const base = minirvMachine.circuit(927);
  const graph: CircuitGraph = { ...base, nodes: base.nodes.map(n => n.id === 'program' ? { ...n, words } : n) };
  const kernel = compileSequential(graph, minirvMachine.library());
  const memory = Array<number>(256).fill(0);
  for (const [address, value] of Object.entries(ram)) memory[Number(address)] = value;
  kernel.reset({ cycle: 0, registers: {}, memories: { memory } });
  const gate = { out: [] as number[], x: [0, 0, 0, 0], ram: memory, halt: false, fault: false };
  let signals: Record<string, Signal> = {};
  for (let instruction = 0; instruction < maxInstructions && !gate.halt && !gate.fault; instruction++) {
    for (let edge = 0; edge < 3; edge++) {
      const pre = signals;
      const outputEvent = pre.Phase === 2 && pre.Halt === 0 && pre.Fault === 0 && minirvIsa.isOutputInstruction(Number(pre.IR));
      signals = kernel.step({ E: 1, R: 0 }, true);
      if (outputEvent) gate.out.push(Number(signals.Out));
    }
    gate.halt = signals.Halt === 1; gate.fault = signals.Fault === 1;
  }
  // 终值直接取整机输出端口（x1–x3 就是机器端口），RAM 从内核状态读回（顶层节点键 'memory'）。
  gate.x = [0, Number(signals.x1 ?? 0), Number(signals.x2 ?? 0), Number(signals.x3 ?? 0)];
  gate.ram = [...(kernel.state().memories?.memory ?? [])].map(Number);
  // —— oracle 侧 ——
  const oracle: OracleState = { pc: 0, x: [0, 0, 0, 0], ram: Array(256).fill(0), out: [], halt: false, fault: false };
  for (const [address, value] of Object.entries(ram)) oracle.ram[Number(address)] = value;
  for (let instruction = 0; instruction < maxInstructions && !oracle.halt && !oracle.fault; instruction++) oracleStep(oracle);
  return { gate, oracle, signals, cycles: kernel.cycle };
}

/** 独立展开计数（同 model.ts 的 check 语义：组件按实例逐层累加）。 */
function expanded(graph: CircuitGraph, library: ComponentLibrary): { nodes: number; wires: number; depth: number } {
  const visit = (target: CircuitGraph, depth: number): { nodes: number; wires: number; depth: number } => {
    let nodes = target.nodes.length, wires = target.wires.length, deep = 0;
    for (const node of target.nodes) if (node.type === 'COMPONENT') {
      const child = library[node.componentKey!];
      if (!child) throw new Error(`组件 ${node.componentKey} 缺失。`);
      const inner = visit(child.graph, depth + 1);
      nodes += inner.nodes; wires += inner.wires; deep = Math.max(deep, inner.depth);
    }
    return { nodes, wires, depth: deep };
  };
  const result = visit(graph, 0);
  return { nodes: result.nodes, wires: result.wires, depth: result.depth + 1 };
}

describe('minirv machine (gate level vs ISA semantics)', () => {
  it('registers the machine under the minirv key with the full instruction list', () => {
    expect(minirvMachine.key).toBe('minirv-927');
    expect(minirvMachine.isa).toBe(minirvIsa);
    expect([...minirvMachine.instructions]).toEqual(
      ['ADD', 'SUB', 'XOR', 'OR', 'AND', 'NOT', 'ADDI', 'LB', 'SB', 'BEQ', 'BNE', 'BLTU', 'BGEU', 'JALR', 'JAL', 'OUT', 'HLT']);
  });

  it('keeps the whole machine within the engine expansion limits', () => {
    const size = expanded(minirvMachine.circuit(927), minirvMachine.library());
    expect(size.depth).toBeLessThanOrEqual(16);
    expect(size.nodes, `展开 ${size.nodes} 节点必须 ≤2000`).toBeLessThanOrEqual(2000);
    expect(size.wires, `展开 ${size.wires} 导线必须 ≤5000`).toBeLessThanOrEqual(5000);
  });

  const microprograms: [string, string, Record<number, number>][] = [
    ['ADD', 'ADDI x1, x0, 3\nADDI x2, x0, 4\nADD x1, x1, x2\nOUT x1\nHLT', {}],
    ['SUB', 'ADDI x1, x0, 10\nADDI x2, x0, 3\nSUB x3, x1, x2\nOUT x3\nHLT', {}],
    ['XOR', 'ADDI x1, x0, 0xF0\nADDI x2, x0, 0x3C\nXOR x3, x1, x2\nOUT x3\nHLT', {}],
    ['OR', 'ADDI x1, x0, 0xF0\nADDI x2, x0, 0x3C\nOR x3, x1, x2\nOUT x3\nHLT', {}],
    ['AND', 'ADDI x1, x0, 0xF0\nADDI x2, x0, 0x3C\nAND x3, x1, x2\nOUT x3\nHLT', {}],
    ['NOT', 'ADDI x1, x0, 0x0F\nNOT x3, x1\nOUT x3\nHLT', {}],
    ['ADDI', 'ADDI x1, x0, 255\nADDI x2, x1, 1\nOUT x2\nHLT', {}],           // 255+1 ≡ 0（mod 256）
    ['LB', 'LB x1, 240(x0)\nOUT x1\nHLT', { 240: 42 }],
    ['SB', 'ADDI x2, x0, 77\nSB x2, 241(x0)\nLB x3, 241(x0)\nOUT x3\nHLT', {}],
    ['BEQ', 'ADDI x1, x0, 5\nBEQ x1, x0, skip\nOUT x1\nskip: HLT', {}],        // 5≠0：不跳，先输出再停
    ['BNE', 'ADDI x1, x0, 5\nBNE x1, x0, skip\nOUT x1\nskip: HLT', {}],        // 5≠0：跳过输出
    ['BLTU', 'ADDI x1, x0, 200\nADDI x2, x0, 100\nBLTU x1, x2, skip\nOUT x1\nskip: HLT', {}],  // 200 ≥ 100（无符号）
    ['BGEU', 'ADDI x1, x0, 200\nADDI x2, x0, 100\nBGEU x2, x1, skip\nOUT x2\nskip: HLT', {}],  // 100 < 200
    ['JALR', 'start: JAL x1, sub\nOUT x2\nHLT\nsub: ADDI x2, x0, 7\nADD x2, x2, x2\nJALR x0, 0(x1)', {}],
    ['JAL', 'JAL x1, next\nOUT x1\nHLT\nnext: OUT x1\nHLT', {}],               // 链接值 = 1
    ['OUT', 'ADDI x3, x0, 9\nOUT x3\nOUT x3\nHLT', {}],                        // 两次输出都记录
    ['HLT', 'ADDI x1, x0, 1\nHLT\nOUT x1', {}],                                // 停机后不执行
  ];
  for (const [name, source, ram] of microprograms) {
    it(`matches ISA semantics for ${name}`, () => {
      const { gate, oracle } = runPair(source, ram);
      expect(gate.out).toEqual(oracle.out);
      expect(gate.x).toEqual(oracle.x);
      expect(gate.ram).toEqual(oracle.ram);
      expect(gate.halt).toBe(oracle.halt);
      expect(gate.fault).toBe(oracle.fault);
    });
  }

  it('runs the countdown loop from the design document (§6)', () => {
    const source = 'ADDI x1, x0, 5\nloop: ADDI x1, x1, 255\nOUT x1\nBNE x1, x0, loop\nHLT';
    const { gate, oracle } = runPair(source);
    expect(gate.out).toEqual([4, 3, 2, 1, 0]);
    expect(gate.out).toEqual(oracle.out);
    expect(gate.x).toEqual(oracle.x);
  });

  it('swaps two RAM bytes with the XOR trick and writes them back', () => {
    const source = ['LB x1, 240(x0)', 'LB x2, 241(x0)', 'OUT x1', 'OUT x2',
      'XOR x1, x1, x2', 'XOR x2, x1, x2', 'XOR x1, x1, x2',
      'SB x1, 240(x0)', 'SB x2, 241(x0)', 'OUT x1', 'OUT x2', 'HLT'].join('\n');
    const { gate, oracle } = runPair(source, { 240: 12, 241: 99 });
    expect(gate.out).toEqual([12, 99, 99, 12]);
    expect(gate.ram[240]).toBe(99); expect(gate.ram[241]).toBe(12);
    expect(gate.ram).toEqual(oracle.ram);
  });

  it('resolves branch and jump offsets across the whole signed range (−32/+31 分支、±128 跳转)', () => {
    const nops = (count: number) => Array<string>(count).fill('ADDI x0, x0, 0');   // NOP = ADDI x0,x0,0（无独立助记符）
    // 分支 −32：循环头在地址 1，BNE 在地址 33（偏移 1−33 = −32）——减到 0 落到 OUT/HLT。
    const backward = ['ADDI x1, x0, 2', 'loop: ADDI x1, x1, 255', ...nops(31), 'BNE x1, x0, loop', 'OUT x1', 'HLT'].join('\n');
    const back = runPair(backward, {}, 300);
    expect(back.gate.out).toEqual([0]);
    expect(back.gate.out).toEqual(back.oracle.out);
    expect(back.gate.halt).toBe(true); expect(back.gate.fault).toBe(false);
    // 分支 +31：地址 0 直跳 31 的 HLT。
    const forward = ['BEQ x0, x0, 31', ...nops(30), 'HLT'].join('\n');
    const gone = runPair(forward);
    expect(gone.gate.halt).toBe(true); expect(gone.gate.fault).toBe(false); expect(gone.gate.out).toEqual([]);
    // JAL 偏移 ±128：0+127 与 0−128 都精确落在 HLT 上，链接值 x1/x2 = 1。
    const max = runPair(['JAL x1, 127', ...nops(126), 'HLT'].join('\n'));
    expect(max.gate.halt).toBe(true); expect(max.gate.x[1]).toBe(1); expect(max.gate.fault).toBe(false);
    const min = runPair(['JAL x2, -128', ...nops(127), 'HLT'].join('\n'));
    expect(min.gate.halt).toBe(true); expect(min.gate.x[2]).toBe(1); expect(min.gate.fault).toBe(false);
  });

  it('computes JALR absolute targets and keeps the link value PC+1', () => {
    const source = 'JAL x3, fn\nOUT x3\nHLT\nfn: OUT x3\nJALR x0, 0(x3)';
    const { gate, oracle } = runPair(source);
    expect(gate.out).toEqual([1, 1]);            // JAL 在地址 0，链接值 = 1；两次 OUT 都读 x3
    expect(gate.out).toEqual(oracle.out);
    expect(gate.x[3]).toBe(1);
  });

  it('discards writes to x0 and reads it as zero', () => {
    const source = 'ADDI x0, x0, 255\nADD x0, x0, x0\nNOT x0, x1\nOUT x0\nLB x0, 240(x0)\nHLT';
    const { gate, oracle } = runPair(source, { 240: 88 });
    expect(gate.x).toEqual([0, 0, 0, 0]);
    expect(gate.x).toEqual(oracle.x);
    expect(gate.out).toEqual([0]);
  });

  it('halts with Fault and no side effects on every §4 illegal encoding', () => {
    const prefix = minirvIsa.assemble(['ADDI x1, x0, 33', 'OUT x1'].join('\n')).words;   // 探针前的合法序列
    // 探针字用 encode(index) + 单保留位翻转构造（行索引：ADD=0 … OUT=15、HLT=16），避免手写位序出错。
    const probe = (index: number, param: number, imm: number, mask: number) => minirvIsa.encode(index, param, imm) | mask;
    const probes: [number, string][] = [
      [probe(0, 0, 0, 1 << 4), 'OP [4] 保留位非零'],
      [probe(0, 0, 0, 1), 'OP [1:0] 保留位非零'],
      [(0 << 13) | (1 << 6), 'OP funct3=001'],
      [probe(2, 0, 0, 1 << 5), 'XOR 带 [5]=1'],
      [probe(5, 0, 0, 2 << 2), 'NOT rs2≠00'],   // rr 格式 encode 不打包 imm，rs2 位手动翻转
      [probe(6, 0, 1, 1 << 8), 'ADDI [8]=1'],
      [probe(7, 0, 1, 1 << 8), 'LB [8]=1'],
      [probe(8, 0, 1, 1 << 8), 'SB [8]=1'],
      [(4 << 13) | (2 << 6), 'BRANCH funct3=010'],
      [(4 << 13) | (4 << 6), 'BRANCH funct3=100'],
      [probe(14, 1, 0, 1), 'JAL [2:0]≠0'],
      [(7 << 13) | (3 << 6), 'SYSTEM funct3=011'],
      [probe(15, 0, 0, 1 << 12), 'OUT F1≠0'],
      [probe(16, 0, 0, 1 << 9), 'HLT F2≠0'],
      [probe(16, 0, 0, 1), 'HLT [5:0]≠0'],
    ];
    for (const [word, why] of probes) {
      expect(minirvIsa.decode(word).valid, `探针 ${word.toString(16)}（${why}）应为非法`).toBe(false);
      // 探针占据地址 2：合法序列先执行完毕（x1=33 输出一次），随后探针停机+故障且无任何副作用。
      const graph = minirvMachine.circuit(927);
      const withProbe: CircuitGraph = { ...graph, nodes: graph.nodes.map(n => n.id === 'program' ? { ...n, words: [...prefix, word] } : n) };
      const kernel = compileSequential(withProbe, minirvMachine.library());
      const memory = Array<number>(256).fill(0); memory[7] = 5;
      kernel.reset({ cycle: 0, registers: {}, memories: { memory } });
      let outputs: number[] = [], last: Record<string, Signal> = {};
      for (let edge = 0; edge < 3 * 5; edge++) {
        const pre = last;
        const outputEvent = pre.Phase === 2 && pre.Halt === 0 && pre.Fault === 0 && minirvIsa.isOutputInstruction(Number(pre.IR));
        last = kernel.step({ E: 1, R: 0 }, true);
        if (outputEvent) outputs.push(Number(last.Out));
      }
      expect(last.Fault, `探针 ${word.toString(16)}（${why}）应触发 Fault`).toBe(1);
      expect(last.Halt).toBe(1);
      expect(outputs, `探针 ${word.toString(16)} 之前不应有副作用`).toEqual([33]);
      expect(last.x1, `探针 ${word.toString(16)} 之前 x1 应保持 33`).toBe(33);   // 非法指令无寄存器副作用
      expect(kernel.state().memories!.memory[7]).toBe(5);                       // RAM 未被触碰
    }
  });

  it('records OUT events through the machine ISA hook (not a hardcoded opcode)', () => {
    // minirv 的 OUT 编码是 111_00_rs_0_000000，与 v1 的 0x8000 完全不同——判题必须走 isOutputInstruction。
    const words = minirvIsa.assemble('ADDI x2, x0, 6\nOUT x2\nHLT').words;
    expect(words[1]).not.toBe(0x8000);
    expect(minirvIsa.isOutputInstruction(words[1])).toBe(true);
    expect(minirvIsa.isOutputInstruction(0x8000)).toBe(false);
  });
});
