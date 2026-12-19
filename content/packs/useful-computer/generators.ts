// 第 8 章的判题数据源：纯 TS 预言机与编译期生成器（期望值全部来自数学模型，不引用任何电路）。
// - executeMinirv / combinational：minirv 指令核心与数据通路组合视图的独立参考模型
//   （17 条指令全语义、x0 写丢弃、非法→Halt+Fault 无副作用、PC 相对跳转与链接值）；
// - regfileScenarios：922 寄存器堆的场景生成器（写入读回、x0 断路、双读口、复位优先）；
// - controllermCases：923 控制器的公开用例生成器（17 条指令代表字 × Z × Borrow × Phase + §4 非法探针）；
// - datapathmScenarios：924 数据通路的场景生成器（逐帧喂指令，含暂停、停机后与复位）；
// - computermScenarios：925 整机的场景生成器（三相位 oracle，逐场景携带程序）。
// 判题与电路是两套独立实现，互为对拍（tests/pack-reference.test.ts）。
import type { Inputs, Outputs } from '../../../src/contracts';
import type { ScenarioSpec } from '../../../src/levelSpec';
import type { CaseGenerator, ScenarioGenerator } from 'logic-level-api';
import { minirvIsa } from './isa-minirv';

/** 单条汇编的指令字（生成器内部组词用；非法探针用 encode+保留位翻转构造）。 */
const word = (source: string): number => minirvIsa.assemble(source).words[0]!;

/** minirv 核心状态：x0 不占存储（x[0] 恒 0），RAM 仅整机预言机持有（数据通路级没有 RAM）。 */
interface MinirvState { x: number[]; ram: number[] | null; out: number; halt: number; fault: number }
const signed = (value: number, bits: number): number => value >= 2 ** (bits - 1) ? value - 2 ** bits : value;

/** 数据通路的组合视图：ALU 结果（Addr）、存数（Store）、跳转目标（Target）都是非门控输出，
 *  Exec=0 或停机时照样可观察——镜像 datapathm 的端口语义，供 924/925 判题共用。
 *  控制信号按控制器语义受 Valid 门控：非法字上 ALUOp=0（加法）、ImmSel=0（吃 rs2）。 */
function combinational(instruction: number, pc: number, x: number[]) {
  const decoded = minirvIsa.decode(instruction);
  const major = (instruction >>> 13) & 7, f1 = (instruction >>> 11) & 3, f2 = (instruction >>> 9) & 3;
  const funct3 = (instruction >>> 6) & 7, bit5 = (instruction >>> 5) & 1, imm8 = instruction & 255;
  const rs2Address = major === 3 || major === 4 ? f1 : (instruction >>> 2) & 3;   // SB/分支的第二寄存器在 F1
  const rs1Value = x[f2], rs2Value = x[rs2Address];
  const immSel = decoded.valid && (major === 1 || major === 2 || major === 3 || major === 5);
  const op = !decoded.valid ? 0
    : major === 0 ? (funct3 === 0 ? bit5 : funct3 === 4 ? 3 : funct3 === 5 ? 5 : funct3 === 6 ? 4 : 2)
    : major === 4 ? 1 : 0;
  const b = immSel ? imm8 : rs2Value;
  const y = op === 0 ? (rs1Value + b) & 255 : op === 1 ? (rs1Value - b) & 255
    : op === 2 ? rs1Value & b : op === 3 ? rs1Value ^ b : op === 4 ? rs1Value | b : ~rs1Value & 255;
  const offset = major === 4 ? signed(instruction & 63, 6) : signed((instruction >>> 3) & 255, 8);
  return { decoded, rs1Value, rs2Value, addr: y, store: rs2Value,
    target: (major === 5 ? y : (pc + offset) & 255) & 255, immSel, major };
}

/** 指令执行核心：应用全部副作用并给出跳转决策；非法→Halt+Fault 且无任何副作用。
 *  pc 是本条指令的地址（链接值 = pc+1；分支目标 = pc+有符号偏移）。 */
function executeMinirv(state: MinirvState, instruction: number, pc: number, data: number): { jump: boolean; target: number } {
  const decoded = minirvIsa.decode(instruction);
  if (!decoded.valid) { state.halt = 1; state.fault = 1; return { jump: false, target: 0 }; }
  const rd = decoded.name === 'JAL' ? decoded.param : decoded.param >> 2;
  const rs1 = decoded.name === 'OUT' ? decoded.param : decoded.param & 3;
  const write = (value: number) => { if (rd !== 0) state.x[rd] = value & 255; };
  switch (decoded.name) {
    case 'ADD': write(state.x[rs1] + state.x[decoded.imm]); break;
    case 'SUB': write(state.x[rs1] - state.x[decoded.imm]); break;
    case 'XOR': write(state.x[rs1] ^ state.x[decoded.imm]); break;
    case 'OR': write(state.x[rs1] | state.x[decoded.imm]); break;
    case 'AND': write(state.x[rs1] & state.x[decoded.imm]); break;
    case 'NOT': write(~state.x[rs1]); break;
    case 'ADDI': write(state.x[rs1] + decoded.imm); break;
    case 'LB': write(data); break;
    case 'SB': if (state.ram) state.ram[(state.x[rs1] + decoded.imm) & 255] = state.x[rd]; break;   // rs2 在 F1
    case 'BEQ': case 'BNE': case 'BLTU': case 'BGEU': {
      const a = state.x[rs1], second = state.x[decoded.param >> 2];     // 分支的 rs2 在 F1
      const taken = decoded.name === 'BEQ' ? a === second : decoded.name === 'BNE' ? a !== second
        : decoded.name === 'BLTU' ? a < second : a >= second;
      return taken ? { jump: true, target: (pc + signed(decoded.imm, 6)) & 255 } : { jump: false, target: 0 };
    }
    case 'JALR': { const link = (pc + 1) & 255; write(link); return { jump: true, target: (state.x[rs1] + decoded.imm) & 255 }; }
    case 'JAL': { const link = (pc + 1) & 255; if (decoded.param !== 0) state.x[decoded.param] = link;
      return { jump: true, target: (pc + signed(decoded.imm, 8)) & 255 }; }
    case 'OUT': state.out = state.x[rs1]; break;
    case 'HLT': state.halt = 1; break;
  }
  return { jump: false, target: 0 };
}

/** 922 寄存器堆的场景生成器：写入读回、x0 写丢弃读恒零、同沿写读、双读口并发与复位优先。 */
export const regfileScenarios: ScenarioGenerator = ({ inputPorts }) => {
  const result: ScenarioSpec[] = [];
  const defaults = Object.fromEntries(inputPorts.map(p => [p.id, 0]));
  const step = (inputs: Inputs = {}, tick = true): { inputs: Inputs; tick: boolean } => ({
    inputs: Object.fromEntries(inputPorts.map(p => [p.id, inputs[p.id] ?? defaults[p.id]])), tick,
  });
  const oracle = () => {
    const x = [0, 0, 0, 0];
    return (i: Inputs, tick: boolean): Outputs => {
      if (tick) {
        if (i.R === 1) x.fill(0);
        else if (i.WEn === 1 && i.WAddr !== 0) x[i.WAddr as number] = i.D as number;
      }
      return { Rs1: x[i.RAddr1 as number], Rs2: x[i.RAddr2 as number], x1: x[1], x2: x[2], x3: x[3] };
    };
  };
  const add = (label: string, ops: { inputs: Inputs; tick: boolean }[]) => {
    const calculate = oracle();
    result.push({ id: `uc-regfile-${result.length + 1}`, label,
      steps: ops.map(({ inputs, tick }) => ({ inputs, tick, expected: calculate(inputs, tick) })) });
  };
  add('写入三个寄存器并从两个读口读回', [
    step({}, false),
    step({ D: 42, WAddr: 1, WEn: 1, RAddr1: 1, RAddr2: 2 }),
    step({ D: 255, WAddr: 2, WEn: 1, RAddr1: 1, RAddr2: 2 }),
    step({ D: 128, WAddr: 3, WEn: 1, RAddr1: 3, RAddr2: 3 }),
    step({ D: 7, WAddr: 1, WEn: 0, RAddr1: 1, RAddr2: 1 }),        // WEn=0：保持 42
    step({ D: 99, WAddr: 2, WEn: 1, RAddr1: 1, RAddr2: 3 }),       // 改写 x2，另一读口不受影响
    step({ RAddr1: 2, RAddr2: 2 }, false),                          // 观察模式：不落沿
  ]);
  add('x0 写丢弃、读恒零', [
    step({}, false),
    step({ D: 200, WAddr: 0, WEn: 1, RAddr1: 0, RAddr2: 0 }),      // 写 x0 被丢弃
    step({ D: 200, WAddr: 1, WEn: 1, RAddr1: 0, RAddr2: 1 }),
    step({ D: 55, WAddr: 0, WEn: 1, RAddr1: 0, RAddr2: 0 }),        // 再次写 x0 仍丢弃
    step({ RAddr1: 3, RAddr2: 0 }, false),
    step({ RAddr1: 0, RAddr2: 0 }, true),                           // 空沿：读口仍是零
  ]);
  add('同沿写读：写使能前后各观察一次', [
    step({}, false),
    step({ D: 17, WAddr: 3, WEn: 1, RAddr1: 3, RAddr2: 3 }, false),  // 落沿前读到旧值 0
    step({ D: 17, WAddr: 3, WEn: 1, RAddr1: 3, RAddr2: 3 }),          // 落沿后读到新值 17
    step({ D: 23, WAddr: 3, WEn: 1, RAddr1: 3, RAddr2: 1 }, false),   // 组合读：还是 17
    step({ D: 23, WAddr: 3, WEn: 1, RAddr1: 3, RAddr2: 1 }),          // 现在是 23
  ]);
  add('复位优先：R=1 时写使能失效', [
    step({}, false),
    step({ D: 90, WAddr: 1, WEn: 1 }), step({ D: 91, WAddr: 2, WEn: 1 }), step({ D: 92, WAddr: 3, WEn: 1 }),
    step({ RAddr1: 1, RAddr2: 3 }, false),
    step({ D: 66, WAddr: 1, WEn: 1, R: 1, RAddr1: 1, RAddr2: 1 }),    // R 优先：全部清零
    step({ D: 66, WAddr: 1, WEn: 1, RAddr1: 1, RAddr2: 1 }, false),
    step({ D: 66, WAddr: 1, WEn: 1, RAddr1: 1, RAddr2: 1 }),          // R 撤销后恢复写入
  ]);
  return result;
};

/** 923 控制器的公开用例：17 条指令的代表字（多套字段与立即数组合）× Z × Borrow × Phase，
 *  加上 §4 每条非法规则一个探针字；全部用例的期望值由关卡 expect 公式给出。 */
export const controllermCases: CaseGenerator = () => {
  const legal: number[] = [];
  for (const [rd, rs1, rs2] of [[1, 2, 3], [3, 1, 2], [2, 3, 1]])
    for (const name of ['ADD', 'SUB', 'XOR', 'OR', 'AND'])
      legal.push(word(`${name} x${rd}, x${rs1}, x${rs2}`));
  for (const [rd, rs1] of [[1, 2], [3, 1], [2, 3]]) legal.push(word(`NOT x${rd}, x${rs1}`));
  for (const name of ['ADDI'])
    for (const [rd, rs1] of [[1, 0], [2, 1], [3, 3]]) for (const imm of [0, 1, 255, 240])
      legal.push(word(`${name} x${rd}, x${rs1}, ${imm}`));
  for (const name of ['LB', 'JALR'])
    for (const [rd, base] of [[1, 0], [2, 1], [3, 3]]) for (const imm of [0, 1, 255, 240])
      legal.push(word(`${name} x${rd}, ${imm}(x${base})`));
  for (const [data, base] of [[1, 0], [2, 1], [3, 3]]) for (const imm of [0, 1, 255, 240])
    legal.push(word(`SB x${data}, ${imm}(x${base})`));
  for (const name of ['BEQ', 'BNE', 'BLTU', 'BGEU'])
    for (const [rs1, rs2] of [[1, 2], [2, 1], [3, 0]]) for (const offset of [0, 1, 31, 32, 63])
      legal.push(word(`${name} x${rs1}, x${rs2}, ${offset - 32}`));   // 覆盖 ±边界与全部有符号区间
  for (const rd of [1, 2, 3]) for (const offset of [0, 127, 128, 255])
    legal.push(word(`JAL x${rd}, ${offset - 128}`));
  for (const rs of [1, 2, 3]) legal.push(word(`OUT x${rs}`));
  legal.push(word('HLT'));
  // §4 非法探针：encode(行索引) + 单保留位翻转（rr 格式的 rs2 位手动 OR）。
  const flip = (index: number, param: number, imm: number, mask: number) => minirvIsa.encode(index, param, imm) | mask;
  const illegal = [
    flip(0, 0, 0, 1 << 4), flip(0, 0, 0, 1), (0 << 13) | (1 << 6), flip(2, 0, 0, 1 << 5),
    flip(5, 0, 0, 2 << 2), flip(6, 0, 1, 1 << 8), flip(7, 0, 1, 1 << 8), flip(8, 0, 1, 1 << 8),
    (4 << 13) | (2 << 6), (4 << 13) | (4 << 6), flip(14, 1, 0, 1), (7 << 13) | (3 << 6),
    flip(15, 0, 0, 1 << 12), flip(16, 0, 0, 1 << 9), flip(16, 0, 0, 1),
  ];
  const words = [...legal, ...illegal];
  return words.flatMap(Instruction => [0, 1].flatMap(Z => [0, 1].flatMap(Borrow =>
    [0, 1, 2, 3].map(Phase => ({ Instruction, Z, Borrow, Phase })))));
};

/** 924 数据通路的场景生成器：一条龙执行示例程序（17 条指令全部走到）+ 逐非法编码锁定场景。
 *  PC 逐条推进，分支/跳转的目标加法器因此全程受检；每个非法字一个独立场景钉死“无副作用”。 */
export const datapathmScenarios: ScenarioGenerator = ({ inputPorts }) => {
  const result: ScenarioSpec[] = [];
  const defaults = Object.fromEntries(inputPorts.map(p => [p.id, 0]));
  const step = (inputs: Inputs = {}, tick = true): { inputs: Inputs; tick: boolean } => ({
    inputs: Object.fromEntries(inputPorts.map(p => [p.id, inputs[p.id] ?? defaults[p.id]])), tick,
  });
  const oracle = () => {
    const state: MinirvState = { x: [0, 0, 0, 0], ram: null, out: 0, halt: 0, fault: 0 };
    return (i: Inputs, tick: boolean): Outputs => {
      if (tick) {
        if (i.R === 1) { state.x = [0, 0, 0, 0]; state.out = 0; state.halt = 0; state.fault = 0; }
        else if (i.Exec === 1 && state.halt === 0) {
          const pre = combinational(i.Instruction, i.PC, state.x);
          // 非法字在数据通路上也要锁存停机+故障（enabled ∧ Invalid），合法字才执行副作用。
          if (pre.decoded.valid) executeMinirv(state, i.Instruction, i.PC, i.Data);
          else { state.halt = 1; state.fault = 1; }
        }
      }
      // 组合输出一律按落沿后的状态重算（写入寄存器的沿会立刻改变 Addr/Target/Store 的观察值）。
      const view = combinational(i.Instruction, i.PC, state.x);
      const d = view.decoded;
      const active = i.Exec === 1 && state.halt === 0 && d.valid ? 1 : 0;
      let jump = 0;
      if (active === 1) {
        if (d.name === 'JAL' || d.name === 'JALR') jump = 1;
        else if (d.name === 'BEQ' || d.name === 'BNE' || d.name === 'BLTU' || d.name === 'BGEU') {
          const a = state.x[d.param & 3], second = state.x[d.param >> 2];
          jump = d.name === 'BEQ' ? (a === second ? 1 : 0) : d.name === 'BNE' ? (a !== second ? 1 : 0)
            : d.name === 'BLTU' ? (a < second ? 1 : 0) : a >= second ? 1 : 0;
        }
      }
      return { x1: state.x[1], x2: state.x[2], x3: state.x[3], Out: state.out, Halt: state.halt, Fault: state.fault,
        Jump: jump, Target: view.target, Addr: view.addr, Store: view.store,
        MemWrite: active === 1 && d.name === 'SB' ? 1 : 0, MemRead: active === 1 && d.name === 'LB' ? 1 : 0 };
    };
  };
  const add = (label: string, ops: { inputs: Inputs; tick: boolean }[]) => {
    const calculate = oracle();
    result.push({ id: `uc-datapath-${result.length + 1}`, label,
      steps: ops.map(({ inputs, tick }) => ({ inputs, tick, expected: calculate(inputs, tick) })) });
  };
  const feed = (source: string, pc: number, data = 85, exec = 1) => ([
    step({ Instruction: word(source), Data: data, PC: pc, Exec: exec }, false),
    step({ Instruction: word(source), Data: data, PC: pc, Exec: exec }),
  ]);
  {
    const ops = [step({ R: 1 }, false), step({ R: 1 })];
    let pc = 0;
    const program = [
      'ADDI x1, x0, 5', 'ADDI x2, x0, 3', 'ADD x3, x1, x2', 'SUB x3, x1, x2', 'XOR x3, x1, x2',
      'OR x3, x1, x2', 'AND x3, x1, x2', 'NOT x3, x1', 'LB x3, 240(x0)', 'SB x2, 240(x0)',
      'JAL x3, 7', 'JALR x3, 0(x1)', 'BEQ x1, x2, -1', 'BNE x1, x2, -2', 'BLTU x1, x2, -3',
      'BGEU x1, x2, -4', 'BLTU x2, x1, 31', 'BGEU x2, x1, -32', 'ADDI x3, x0, 5', 'BEQ x1, x3, 5',
      'OUT x1', 'ADDI x0, x0, 255', 'ADD x0, x1, x2', 'LB x0, 240(x0)', 'HLT',
      'ADDI x1, x0, 99',   // 停机后喂指令：Exec=1 也不再生效
    ];
    for (const source of program) { ops.push(...feed(source, pc)); pc = (pc + 1) & 255; }
    ops.push(step({ Instruction: word('ADDI x1, x0, 1'), Exec: 0, PC: 40 }, false));   // 暂停：组合输出仍可观察
    ops.push(step({ Instruction: word('ADDI x1, x0, 1'), Exec: 0, PC: 40 }));
    ops.push(step({ Instruction: word('ADDI x1, x0, 1'), Exec: 1, PC: 40 }, false));   // 复位前的最后观察
    ops.push(step({ R: 1, Instruction: word('ADDI x1, x0, 1'), Exec: 1, PC: 40 }, false), step({ R: 1, Instruction: word('ADDI x1, x0, 1'), Exec: 1, PC: 40 }));
    ops.push(step({ Instruction: word('OUT x1'), PC: 7 }, false), step({ Instruction: word('OUT x1'), PC: 7 }));
    add('全部 17 条指令、x0 恒零、暂停、停机与复位', ops);
  }
  // 逐非法编码：先置数并输出，喂非法字（观察+落沿），再验证寄存器与输出都无变化，最后复位。
  const flips = [
    (0 << 13) | (1 << 4), (0 << 13) | 1, (0 << 13) | (1 << 6), minirvIsa.encode(2, 0, 0) | (1 << 5),
    minirvIsa.encode(5, 0, 0) | (2 << 2), minirvIsa.encode(6, 0, 1) | (1 << 8), (4 << 13) | (2 << 6),
    (4 << 13) | (4 << 6), minirvIsa.encode(14, 1, 0) | 1, (7 << 13) | (3 << 6),
    minirvIsa.encode(15, 0, 0) | (1 << 12), minirvIsa.encode(16, 0, 0) | (1 << 9), minirvIsa.encode(16, 0, 0) | 1,
  ];
  for (const bad of flips) {
    add(`非法编码 0x${bad.toString(16).toUpperCase()} 无副作用并锁定`, [
      step({}, false),
      ...feed('ADDI x1, x0, 33', 0), ...feed('OUT x1', 1), ...feed('ADDI x2, x0, 66', 2),
      step({ Instruction: bad, Data: 255, PC: 3, Exec: 1 }, false), step({ Instruction: bad, Data: 255, PC: 3, Exec: 1 }),
      ...feed('OUT x2', 4),        // Fault 锁定后不再执行
      step({ R: 1, Instruction: bad, PC: 5 }, false), step({ R: 1, Instruction: bad, PC: 5 }),   // 复位清 Fault
      ...feed('OUT x2', 6),
    ]);
  }
  return result;
};

/** 925 整机的演示程序表：defaultProgram 取第一条（自减循环），逐程序一个场景。
 *  非法探针无法用助记符书写（汇编器只认合法行），经 extraWords 以字面值追加。 */
export const machinePrograms: { id: string; label: string; source: string; extraWords?: number[]; cycles: number }[] = [
  { id: 'countdown', label: '自减循环：输出 4 到 0', cycles: 72,
    source: 'ADDI x1, x0, 5\nloop: ADDI x1, x1, 255\nOUT x1\nBNE x1, x0, loop\nHLT' },
  { id: 'subroutine', label: '子程序调用与返回：输出 14', cycles: 36,
    source: 'JAL x1, fn\nOUT x2\nHLT\nfn: ADDI x2, x0, 7\nADD x2, x2, x2\nJALR x0, 0(x1)' },
  { id: 'lb-sb', label: '读内存、写回与再读：输出 52、9', cycles: 30,
    source: 'LB x1, 240(x0)\nADDI x2, x0, 9\nSB x2, 241(x0)\nLB x3, 241(x0)\nOUT x1\nOUT x3\nHLT' },
  { id: 'branch-taken', label: '条件分支命中路径：输出 1', cycles: 36,
    source: 'ADDI x1, x0, 5\nADDI x2, x0, 3\nADDI x3, x0, 1\nBEQ x1, x2, 5\nBLTU x1, x2, 4\nBGEU x2, x1, 3\nBNE x1, x2, 2\nADDI x3, x3, 255\nOUT x3\nHLT' },
  { id: 'branch-skip', label: '条件分支跳过输出：无输出', cycles: 36,
    source: 'ADDI x1, x0, 5\nADDI x2, x0, 5\nADDI x3, x0, 7\nBNE x1, x2, 3\nOUT x3\nOUT x3\nBEQ x1, x2, 2\nOUT x3\nHLT' },
  { id: 'fault', label: '非法编码停机并故障：输出 33 后停止', cycles: 27,
    source: 'ADDI x1, x0, 33\nOUT x1',
    // 探针字 = SYSTEM 主操作码 + funct3=011（§4 非法）占地址 2：先输出 33，随后停机+故障且无副作用。
    extraWords: [(7 << 13) | (3 << 6)] },
  { id: 'swap', label: 'XOR 交换并写回内存：输出 12、99、99、12', cycles: 48,
    source: 'LB x1, 240(x0)\nLB x2, 241(x0)\nOUT x1\nOUT x2\nXOR x1, x1, x2\nXOR x2, x1, x2\nXOR x1, x1, x2\nSB x1, 240(x0)\nSB x2, 241(x0)\nOUT x1\nOUT x2\nHLT' },
];

/** 925 整机场景生成器：三相位 oracle（取指-译码-执行），逐程序一个场景并穿插暂停/复位。 */
export const computermScenarios: ScenarioGenerator = ({ inputPorts }) => {
  const result: ScenarioSpec[] = [];
  const defaults = Object.fromEntries(inputPorts.map(p => [p.id, 0]));
  const step = (inputs: Inputs = {}, tick = true): { inputs: Inputs; tick: boolean } => ({
    inputs: Object.fromEntries(inputPorts.map(p => [p.id, inputs[p.id] ?? defaults[p.id]])), tick,
  });
  for (const program of machinePrograms) {
    const words = [...minirvIsa.assemble(program.source).words, ...(program.extraWords ?? [])];
    const calculate = computermOracle(words);
    const ops = [step({}, false), step({ E: 1, R: 1 })];
    for (let cycle = 0; cycle < program.cycles; cycle++) {
      ops.push(step({ E: 1 }));
      if (cycle < 6 || cycle % 9 === 0) ops.push(step({ E: 1 }, false), step({ E: 0 }));
    }
    // 停机后复位一次：验证 ROM 保留、RAM 清空与从零重新取指。
    ops.push(step({ E: 0, R: 1 }, false), step({ E: 0, R: 1 }), step({ E: 1 }), step({ E: 0 }), step({ E: 1 }), step({ E: 1 }));
    result.push({ id: `uc-computer-${result.length + 1}`, label: program.label, program: [...words],
      steps: ops.map(({ inputs, tick }) => ({ inputs, tick, expected: calculate(inputs, tick) })) });
  }
  return result;
};

/** 925 整机参考模型：三相位状态机（镜像第 44 关架构），RAM 写在执行沿、复位清全部状态。 */
export function computermOracle(program: number[]): (inputs: Inputs, tick: boolean) => Outputs {
  const state: MinirvState = { x: [0, 0, 0, 0], ram: Array<number>(256).fill(0), out: 0, halt: 0, fault: 0 };
  let PC = 0, IR = 0, Phase = 0;
  return (i, tick): Outputs => {
    if (tick) {
      if (i.R === 1) {
        state.x = [0, 0, 0, 0]; state.out = 0; state.halt = 0; state.fault = 0;
        PC = IR = Phase = 0; (state.ram as number[]).fill(0);
      } else if (i.E === 1 && state.halt === 0) {
        if (Phase === 0) { IR = program[PC] ?? 0; Phase = 1; }
        else if (Phase === 1) Phase = 2;
        else {
          const view = combinational(IR, PC, state.x);
          const branch = executeMinirv(state, IR, PC, (state.ram as number[])[view.addr]);
          if (state.halt === 0) { PC = branch.jump ? branch.target : (PC + 1) & 255; Phase = 0; }
        }
      }
    }
    const view = combinational(IR, PC, state.x);
    return { PC, IR, Phase, x1: state.x[1], x2: state.x[2], x3: state.x[3], Out: state.out,
      Halt: state.halt, Fault: state.fault, Memory: (state.ram as number[])[view.addr] };
  };
}
