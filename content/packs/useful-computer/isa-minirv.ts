// minirv 指令集（「逻辑工坊」第二套 ISA）：参考一生一芯（ysyx）minirv 教学子集的设计原则——
// x0 恒零、load/store 架构、寄存器-寄存器运算、ADDI 万能立即数、JALR 调用返回——按游戏引擎的
// 硬约束（ROM 原语 256×16、RAM 原语 256×8）压缩为 8 位数据 / 16 位指令字 / 4 寄存器 x0–x3。
// 一条指令最多引用 3 个寄存器、访存带 偏移(基址) 括号寻址，装不进 createFieldIsa 的
// opcode·param·imm 三段式，故按 isa.ts 模块注释的许可手写实现 Isa 接口；设计说明与示例
// 程序见 docs/minirv-design.md。
//
// 指令字 16 位 = opcode[15:13] · F1[12:11] · F2[10:9] · funct3[8:6] · 低位[5:0]：
//   000 OP      F1=rd  F2=rs1  funct3=000 加/减（[5] 区分）、100 XOR、101 NOT、110 OR、111 AND，
//               [3:2]=rs2；[4] 与 [1:0] 恒为保留 0，NOT 还要求 rs2=0
//   001 ADDI    F1=rd  F2=rs1  [8]=0，imm8=[7:0]            rd ← rs1+imm8（NOP 即 ADDI x0,x0,0）
//   010 LB      F1=rd  F2=rs1  [8]=0，imm8=[7:0]            rd ← RAM[(rs1+imm8) mod 256]
//   011 SB      F1=rs2 F2=rs1  [8]=0，imm8=[7:0]            RAM[(rs1+imm8) mod 256] ← rs2
//   100 BRANCH  F1=rs2 F2=rs1  funct3=000/001/110/111 选 BEQ/BNE/BLTU/BGEU（RV32I 真值），off6=[5:0]
//   101 JALR    F1=rd  F2=rs1  [8]=0，imm8=[7:0]            rd←PC+1；PC ← rs1+imm8
//   110 JAL     F1=rd           off8=[10:3] 有符号，[2:0]=0  rd←PC+1；PC ← PC+off8
//   111 SYSTEM  funct3=000 OUT（源在 F2=rs1，其余位 0）/ 001 HLT（其余位 0）
// 八个主操作码全部有主——没有未知操作码，非法性全部由 funct3 与保留位承载（保留位探针是 v1
// 的教学传统）；非法编码 valid=false，机器侧沿用 v1 约定译为停机+故障且无副作用。
// 立即数一律无符号 0–255（与 mod-256 的游戏心智一致），符号只存在于跳转偏移；分支/跳转的目标
// 是相对偏移：标签解析为「标签地址 − 本条地址」，数字直接就是相对偏移（可带负号）。
//
// encode/decode 的 param/imm 打包（全 65536 字扫描测试钉死）：
//   param = (F1 << 2) | F2（两个槽位都是寄存器的格式）；JAL 的 F2 属于偏移、OUT 没有 F1，
//           这两条单寄存器指令的 param 就是该寄存器；HLT 的 param = imm = 0
//   imm   = rrr:rs2（0–3）/ rr:0 / rri·load·store·jalr:imm8 / branch:off6（0–63）/ jump:off8（0–255）
// 行表的 opcode 字段是行索引（encode/decode 的往返键），不是指令字的 opcode 位段——
// ADD 与 SUB 共享主操作码 000，要靠 funct3 与 [5] 才能区分。
//
// 规则提醒：本文件对宿主 src 只做 type import（docs/level-authoring.md「关卡包」一节）；
// 机器电路与关卡注册是下一阶段的独立计划，这里只交付指令集本体。
import type { AssemblyListing, AssemblyResult, DecodedInstruction, InstructionFilter, Isa, IsaInstruction } from '../../../src/isa';

/** minirv 用到的操作数形态子集（HLT 无操作数复用 fixed；v1 的四种形态不在本指令集出现）。 */
type MinirvForm = 'rrr' | 'rr' | 'rri' | 'load' | 'store' | 'branch' | 'jump' | 'jalr' | 'out' | 'fixed';

/** 内部指令行：接口行之外再挂主操作码与 funct3 的真实位形。 */
interface MinirvInstruction extends IsaInstruction {
  readonly form: MinirvForm;
  /** 主操作码位段 word[15:13]。 */
  readonly major: number;
  /** funct3 位段 word[8:6]；I 型格式的该位段并入立即数（仅要求 [8]=0），本字段记 0 占位。 */
  readonly funct3: number;
  /** 指令参考表的编码列：主操作码·funct3 位段与保留位约束（§4 合法集的逐条对照源）。 */
  readonly encoding: string;
}

const instructionTable: readonly MinirvInstruction[] = [
  { mnemonic: 'ADD', opcode: 0, major: 0, funct3: 0, form: 'rrr', encoding: '000·000 [5]=0', effect: 'rd ← rs1 + rs2（mod 256）' },
  { mnemonic: 'SUB', opcode: 1, major: 0, funct3: 0, form: 'rrr', encoding: '000·000 [5]=1', effect: 'rd ← rs1 - rs2（mod 256）' },
  { mnemonic: 'XOR', opcode: 2, major: 0, funct3: 4, form: 'rrr', encoding: '000·100', effect: 'rd ← rs1 按位异或 rs2' },
  { mnemonic: 'OR', opcode: 3, major: 0, funct3: 6, form: 'rrr', encoding: '000·110', effect: 'rd ← rs1 按位或 rs2' },
  { mnemonic: 'AND', opcode: 4, major: 0, funct3: 7, form: 'rrr', encoding: '000·111', effect: 'rd ← rs1 按位与 rs2' },
  { mnemonic: 'NOT', opcode: 5, major: 0, funct3: 5, form: 'rr', encoding: '000·101', effect: 'rd ← rs1 按位取反' },
  { mnemonic: 'ADDI', opcode: 6, major: 1, funct3: 0, form: 'rri', encoding: '001 [8]=0', effect: 'rd ← rs1 + 立即数（mod 256）' },
  { mnemonic: 'LB', opcode: 7, major: 2, funct3: 0, form: 'load', encoding: '010 [8]=0', effect: 'rd ← RAM[(rs1 + imm) mod 256]' },
  { mnemonic: 'SB', opcode: 8, major: 3, funct3: 0, form: 'store', encoding: '011 [8]=0', effect: 'RAM[(rs1 + imm) mod 256] ← rs2' },
  { mnemonic: 'BEQ', opcode: 9, major: 4, funct3: 0, form: 'branch', encoding: '100·000', effect: 'rs1 = rs2 时相对跳转' },
  { mnemonic: 'BNE', opcode: 10, major: 4, funct3: 1, form: 'branch', encoding: '100·001', effect: 'rs1 ≠ rs2 时相对跳转' },
  { mnemonic: 'BLTU', opcode: 11, major: 4, funct3: 6, form: 'branch', encoding: '100·110', effect: 'rs1 < rs2（无符号）时相对跳转' },
  { mnemonic: 'BGEU', opcode: 12, major: 4, funct3: 7, form: 'branch', encoding: '100·111', effect: 'rs1 ≥ rs2（无符号）时相对跳转' },
  { mnemonic: 'JALR', opcode: 13, major: 5, funct3: 0, form: 'jalr', encoding: '101 [8]=0', effect: 'rd ← PC+1；PC ← rs1 + imm' },
  { mnemonic: 'JAL', opcode: 14, major: 6, funct3: 0, form: 'jump', encoding: '110 [2:0]=0', effect: 'rd ← PC+1；PC ← PC + 偏移' },
  { mnemonic: 'OUT', opcode: 15, major: 7, funct3: 0, form: 'out', encoding: '111·000 其余=0', effect: 'Out ← rs1' },
  { mnemonic: 'HLT', opcode: 16, major: 7, funct3: 1, form: 'fixed', encoding: '111·001 其余=0', effect: '停机' },
];

// 自检：opcode 字段必须等于行索引（encode/decode 的往返键），助记符互不重复。
if (instructionTable.some((row, index) => row.opcode !== index)
  || new Set(instructionTable.map(row => row.mnemonic)).size !== instructionTable.length)
  throw new Error('minirv 指令表的 opcode 字段与行索引不一致。');

const byName = new Map(instructionTable.map(row => [row.mnemonic, row]));
const maxProgramWords = 256;   // ROM 原语 256×16
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
// 返回类型注解写法是必须的（同 src/isa.ts 的 fail）：TS 5.9.3 对 `const f = (…): never => …`
// 简写不做控制流收窄，`if (!x) fail(…)` 之后 x 仍视为可空。
const fail: (line: number, message: string) => never =
  (line, message) => { throw new Error(`第 ${line} 行：${message}`); };

/** 编码一条指令字；opcode 为行索引，param/imm 按形态打包（见文件头），字段不做合法性检查。 */
const encode = (opcode: number, param = 0, imm = 0): number => {
  const row = instructionTable[opcode];
  if (!row) throw new Error(`minirv：未知指令索引 ${opcode}。`);
  const f1 = (param >> 2) & 3, f2 = param & 3;   // 双寄存器形态的 param = (F1 << 2) | F2
  switch (row.form) {
    case 'rrr': return (row.major << 13) | (f1 << 11) | (f2 << 9) | (row.funct3 << 6) | (row.mnemonic === 'SUB' ? 1 << 5 : 0) | ((imm & 3) << 2);
    case 'rr': return (row.major << 13) | (f1 << 11) | (f2 << 9) | (row.funct3 << 6);
    case 'rri': case 'load': case 'store': case 'jalr': return (row.major << 13) | (f1 << 11) | (f2 << 9) | (imm & 255);
    case 'branch': return (row.major << 13) | (f1 << 11) | (f2 << 9) | (row.funct3 << 6) | (imm & 63);
    case 'jump': return (row.major << 13) | ((param & 3) << 11) | ((imm & 255) << 3);
    case 'out': return (row.major << 13) | ((param & 3) << 9);
    case 'fixed': return (row.major << 13) | (row.funct3 << 6);
  }
};

/** 译码并校验保留位；非法编码 valid=false、name='INVALID'，param/imm 退化为原始位段切片。 */
const decode = (word: number): DecodedInstruction => {
  const major = (word >>> 13) & 7, f1 = (word >>> 11) & 3, f2 = (word >>> 9) & 3, funct3 = (word >>> 6) & 7;
  const invalid = (): DecodedInstruction => ({ opcode: major, param: f1, imm: word & 511, valid: false, name: 'INVALID' });
  switch (major) {
    case 0: {  // OP：[4]/[1:0] 恒 0；[5] 只在 funct3=000 时是减法选择，否则保留 0；NOT 的 rs2 必须为 0
      if (((word >>> 4) & 1) !== 0 || (word & 3) !== 0) return invalid();
      const subtract = (word >>> 5) & 1, rs2 = (word >>> 2) & 3;
      const name = funct3 === 0 ? (subtract ? 'SUB' : 'ADD')
        : funct3 === 4 ? 'XOR' : funct3 === 5 ? 'NOT' : funct3 === 6 ? 'OR' : funct3 === 7 ? 'AND' : '';
      const row = byName.get(name);
      if (!row || funct3 !== 0 && subtract !== 0 || name === 'NOT' && rs2 !== 0) return invalid();
      return { opcode: row.opcode, param: (f1 << 2) | f2, imm: name === 'NOT' ? 0 : rs2, valid: true, name };
    }
    case 1: case 2: case 3: case 5: {  // ADDI/LB/SB/JALR：[8] 保留 0，imm8=[7:0]
      if (((word >>> 8) & 1) !== 0) return invalid();
      const row = byName.get(major === 1 ? 'ADDI' : major === 2 ? 'LB' : major === 3 ? 'SB' : 'JALR')!;
      return { opcode: row.opcode, param: (f1 << 2) | f2, imm: word & 255, valid: true, name: row.mnemonic };
    }
    case 4: {  // BRANCH：funct3 取 RV32I 分支真值 000/001/110/111，off6=[5:0]
      const row = byName.get(funct3 === 0 ? 'BEQ' : funct3 === 1 ? 'BNE' : funct3 === 6 ? 'BLTU' : funct3 === 7 ? 'BGEU' : '');
      if (!row) return invalid();
      return { opcode: row.opcode, param: (f1 << 2) | f2, imm: word & 63, valid: true, name: row.mnemonic };
    }
    case 6:  // JAL：off8=[10:3] 有符号，[2:0] 保留 0
      if ((word & 7) !== 0) return invalid();
      return { opcode: byName.get('JAL')!.opcode, param: f1, imm: (word >>> 3) & 255, valid: true, name: 'JAL' };
    default: {  // SYSTEM：funct3=000 OUT（源在 F2）/ 001 HLT，其余 funct3 与保留位非法
      if (funct3 === 0 && f1 === 0 && (word & 63) === 0)
        return { opcode: byName.get('OUT')!.opcode, param: f2, imm: 0, valid: true, name: 'OUT' };
      if (funct3 === 1 && f1 === 0 && f2 === 0 && (word & 63) === 0)
        return { opcode: byName.get('HLT')!.opcode, param: 0, imm: 0, valid: true, name: 'HLT' };
      return invalid();
    }
  }
};

/** 编程判题据此把 OUT 记为输出事件（v1 判题硬编码 0x8000，minirv 机器将改走本接口）。 */
const isOutputInstruction = (word: number): boolean => {
  const decoded = decode(word);
  return decoded.valid && decoded.name === 'OUT';
};

const register = (token: string, line: number): number => {
  const match = /^x([0-3])$/i.exec(token);
  if (!match) fail(line, `寄存器 ${token} 必须为 x0–x3。`);
  return Number(match[1]);
};

/** 无符号立即数 0–255；符号只存在于跳转偏移（与 v1 的字节解析同构：十进制或 0x 十六进制）。 */
const immediate = (token: string, line: number): number => {
  if (!/^(?:\d+|0x[0-9a-f]+)$/i.test(token)) fail(line, `立即数 ${token} 必须为十进制或 0x 十六进制。`);
  const value = Number(token);
  if (value > 255) fail(line, `立即数超出 0–255。`);
  return value;
};

/** 括号寻址 偏移(基址)（如 240(x0)、0(x3)）：偏移为无符号立即数，基址为寄存器。 */
const paren = (token: string, line: number): { offset: number; base: number } => {
  const match = /^(0x[0-9a-f]+|\d+)\s*\(\s*x([0-3])\s*\)$/i.exec(token);
  if (!match) fail(line, `地址 ${token} 必须形如 偏移(基址)，如 240(x0)。`);
  const offset = Number(match[1]);
  if (offset > 255) fail(line, `地址偏移超出 0–255。`);
  return { offset, base: Number(match[2]) };
};

/** 分支/跳转目标：标签解析为「标签地址 − 本条地址」的相对偏移；数字本身就是相对偏移（可带负号）。 */
const relative = (token: string, line: number, address: number, labels: Map<string, number>, bits: 6 | 8): number => {
  let value: number;
  if (identifier.test(token)) {
    const target = labels.get(token.toLowerCase());
    if (target === undefined) fail(line, `未知标签 ${token}。`);
    value = target - address;
  } else {
    if (!/^-?\d+$|^0x[0-9a-f]+$/i.test(token)) fail(line, `偏移 ${token} 必须为标签或数字偏移（十进制可带负号）。`);
    value = Number(token);
  }
  const span = 2 ** (bits - 1);
  if (value < -span || value > span - 1)
    fail(line, `${bits === 6 ? '分支' : '跳转'}偏移 ${value} 超出 ${-span}–${span - 1}。`);
  return value & (2 ** bits - 1);
};

/** 两遍扫描汇编：先收集标签再生成指令字；传入 filter 时只接受其指令子集（与 v1 同一双闸门）。 */
const assemble = (source: string, filter?: InstructionFilter): AssemblyResult => {
  if (source.length > 32000) fail(1, '源程序超过 32,000 字符。');
  const labels = new Map<string, number>();
  const pending: { code: string; line: number; text: string }[] = [];
  source.split(/\r\n|\n|\r/).forEach((text, index) => {
    const line = index + 1;
    let code = text.split(';')[0].trim();
    if (!code) return;
    if (code.includes(':')) {
      const colon = code.indexOf(':');
      const label = code.slice(0, colon).trim();
      if (!identifier.test(label)) fail(line, '标签必须是字母或下划线开头的标识符。');
      if (labels.has(label.toLowerCase())) fail(line, `标签 ${label} 重复定义。`);
      if (pending.length >= maxProgramWords) fail(line, `标签地址超出 0–${maxProgramWords - 1}。`);
      labels.set(label.toLowerCase(), pending.length);
      code = code.slice(colon + 1).trim();
      if (!code) return;
    }
    if (pending.length >= maxProgramWords) fail(line, `程序最多容纳 ${maxProgramWords} 条指令。`);
    pending.push({ code, line, text: text.trim() });
  });
  const listing = pending.map(({ code, line, text }, address): AssemblyListing => {
    const match = /^([A-Za-z]+)(?:\s+(.*))?$/.exec(code);
    if (!match) fail(line, '指令格式错误。');
    const mnemonic = match[1]!.toUpperCase();
    const row = byName.get(mnemonic);
    if (!row) fail(line, `未知指令 ${mnemonic}。`);
    if (filter && !filter.instructions.includes(mnemonic)) fail(line, `${filter.name}不支持指令 ${mnemonic}。`);
    const args = match[2]?.trim().split(',').map(part => part.trim()) ?? [];
    const take = (count: number, shape: string): string[] => {
      if (args.length !== count || args.some(part => !part)) fail(line, `${mnemonic} 格式为 ${shape}。`);
      return args;
    };
    let word = 0;
    switch (row.form) {
      case 'rrr': {
        const [rd, rs1, rs2] = take(3, `${mnemonic} rd, rs1, rs2`);
        word = encode(row.opcode, (register(rd, line) << 2) | register(rs1, line), register(rs2, line));
        break;
      }
      case 'rr': {
        const [rd, rs1] = take(2, `${mnemonic} rd, rs1`);
        word = encode(row.opcode, (register(rd, line) << 2) | register(rs1, line), 0);
        break;
      }
      case 'rri': {
        const [rd, rs1, imm] = take(3, `${mnemonic} rd, rs1, 立即数`);
        word = encode(row.opcode, (register(rd, line) << 2) | register(rs1, line), immediate(imm, line));
        break;
      }
      case 'load': case 'jalr': {
        const [rd, addr] = take(2, `${mnemonic} rd, 偏移(基址)`);
        const { offset, base } = paren(addr, line);
        word = encode(row.opcode, (register(rd, line) << 2) | base, offset);
        break;
      }
      case 'store': {
        const [rs2, addr] = take(2, `${mnemonic} rs2, 偏移(基址)`);
        const { offset, base } = paren(addr, line);
        word = encode(row.opcode, (register(rs2, line) << 2) | base, offset);
        break;
      }
      case 'branch': {
        const [rs1, rs2, target] = take(3, `${mnemonic} rs1, rs2, 目标`);
        word = encode(row.opcode, (register(rs2, line) << 2) | register(rs1, line), relative(target, line, address, labels, 6));
        break;
      }
      case 'jump': {
        const [rd, target] = take(2, `${mnemonic} rd, 目标`);
        word = encode(row.opcode, register(rd, line), relative(target, line, address, labels, 8));
        break;
      }
      case 'out': {
        const [rs] = take(1, `${mnemonic} rs`);
        word = encode(row.opcode, register(rs, line), 0);
        break;
      }
      case 'fixed':
        if (args.length) fail(line, `${mnemonic} 不接受参数。`);
        word = encode(row.opcode);
        break;
    }
    return { address, word, line, text };
  });
  return { words: listing.map(entry => entry.word), listing, labels: Object.fromEntries(labels) };
};

/** 把指令字恢复成可编辑源码：偏移按有符号打印（分支 −32–31、跳转 −128–127），非法字或超出 filter 子集则抛错。 */
const disassemble = (words: number[], filter?: InstructionFilter): string => {
  if (words.length > maxProgramWords) throw new Error(`地址 ${maxProgramWords}：程序最多容纳 ${maxProgramWords} 个字。`);
  const signed = (value: number, bits: number): number => value >= 2 ** (bits - 1) ? value - 2 ** bits : value;
  return words.map((word, address) => {
    const decoded = decode(word);
    if (!Number.isInteger(word) || word < 0 || word > 0xffff || !decoded.valid)
      throw new Error(`地址 ${address}：非法指令字 ${String(word)}。`);
    if (filter && !filter.instructions.includes(decoded.name))
      throw new Error(`地址 ${address}：指令字 ${String(word)} 超出${filter.name}支持的指令集。`);
    const first = `x${decoded.param >> 2}`, second = `x${decoded.param & 3}`;   // param = (F1 << 2) | F2
    switch (byName.get(decoded.name)!.form) {
      case 'rrr': return `${decoded.name} ${first}, ${second}, x${decoded.imm}`;
      case 'rr': return `${decoded.name} ${first}, ${second}`;
      case 'rri': return `${decoded.name} ${first}, ${second}, ${decoded.imm}`;
      case 'load': case 'store': case 'jalr': return `${decoded.name} ${first}, ${decoded.imm}(${second})`;
      case 'branch': return `${decoded.name} ${second}, ${first}, ${signed(decoded.imm, 6)}`;
      case 'jump': return `${decoded.name} x${decoded.param}, ${signed(decoded.imm, 8)}`;
      case 'out': return `${decoded.name} x${decoded.param}`;
      case 'fixed': return decoded.name;
    }
  }).join('\n');
};

/** minirv 指令集（逻辑工坊版）：8 位数据 / 16 位指令字 / 4 寄存器，17 条指令。 */
export const minirvIsa: Isa = {
  key: 'isa-minirv', name: 'minirv 指令集',
  wordBits: 16, maxProgramWords, registers: ['x0', 'x1', 'x2', 'x3'],
  instructions: instructionTable,
  encode, decode, isOutputInstruction, assemble, disassemble,
};

/** 17 条助记符清单：未来 MachineDescriptor 的 InstructionFilter.instructions 直接取用。 */
export const minirvInstructions: readonly string[] = instructionTable.map(row => row.mnemonic);
