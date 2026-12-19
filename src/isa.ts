// ISA 抽象层：一套指令集架构对汇编器/反汇编器/判题暴露的全部契约。
// v1（computerIsa）是现役的 10 条指令 16 位格式；v2 只需实现同一接口——字段布局相同时
// 直接用 createFieldIsa 组装，语法完全不同则手写实现。指令效果不在这里：
// 判题与执行始终来自机器注册表中那台机器的门级电路（见 machines.ts / programmingRunner.ts）。
// 本模块保持零依赖，供 architectureSpec、assembler、storage、UI 与关卡包共同引用。

/** 汇编清单中的一行：地址、指令字、源行号与源文本。 */
export interface AssemblyListing {
  address: number;
  word: number;
  line: number;
  text: string;
}

export interface AssemblyResult {
  words: number[];
  listing: AssemblyListing[];
  labels: Record<string, number>;
}

/** 操作数语法形态：决定汇编语法、反汇编输出与保留位（param/imm）合法性。 */
export type OperandForm =
  | 'fixed'          // 无操作数；param 与 imm 都必须为 0（NOP/ADD/OUT/HLT…）
  | 'register-imm'   // 「寄存器, 立即数」；param 选择寄存器（如 MOVI A, 5）
  | 'byte'           // 一个字面量地址，十进制或 0x 十六进制（如 LOAD 240）
  | 'target'         // 一个跳转目标：标签或字面量地址（如 JZ done）
  // —— 多寄存器形态：超出 createFieldIsa 的三段式布局，由手写 Isa 实现（见 minirv 指令集）：
  | 'rrr'            // 「rd, rs1, rs2」三寄存器运算（如 ADD x1, x2, x3）
  | 'rr'             // 「rd, rs1」两寄存器（如 NOT x1, x2）
  | 'rri'            // 「rd, rs1, 立即数」（如 ADDI x1, x2, 5）
  | 'load'           // 「rd, imm(rs1)」读内存（如 LB x1, 240(x0)）
  | 'store'          // 「rs2, imm(rs1)」写内存（如 SB x1, 0(x2)）
  | 'branch'         // 「rs1, rs2, 目标」条件分支，目标为标签或相对偏移（如 BEQ x1, x2, done）
  | 'jump'           // 「rd, 目标」相对跳转并链接（如 JAL x0, loop）
  | 'jalr'           // 「rd, imm(rs1)」寄存器跳转并链接（如 JALR x1, 0(x3)）
  | 'out';           // 「rs」输出源寄存器（如 OUT x1）

export interface IsaInstruction {
  /** 大写助记符（汇编源码大小写不敏感）。 */
  readonly mnemonic: string;
  readonly opcode: number;
  readonly form: OperandForm;
  /** 一句话说明，供指令参考表展示。 */
  readonly effect: string;
  /** 编码展示文案（手写 ISA 专用）：指令字中固定位段与保留位约束的紧凑写法
   *  （如 minirv 的「主操作码·funct3」）。缺省（createFieldIsa 的三段式 ISA）
   *  指令参考表直接展示 opcode 字段本身。 */
  readonly encoding?: string;
}

export interface DecodedInstruction {
  opcode: number;
  param: number;
  imm: number;
  valid: boolean;
  name: string;
}

/** 机器指令集的最小结构（machines.ts 的 MachineDescriptor 结构兼容；避免汇编器反向依赖注册表）。 */
export interface InstructionFilter {
  name: string;
  instructions: readonly string[];
  /** 该机使用的指令集；缺省为 v1（computerIsa）。 */
  readonly isa?: Isa;
}

export interface Isa {
  /** 诊断用注册键（机器描述符直接持有对象引用，不做键解析）。 */
  readonly key: string;
  /** 展示名。 */
  readonly name: string;
  /** 指令字位宽。 */
  readonly wordBits: number;
  /** 程序地址空间大小（ROM 可容纳的指令字数）。 */
  readonly maxProgramWords: number;
  /** param 字段可索引的寄存器名表（如 ['A','B']，param=寄存器下标）。 */
  readonly registers: readonly string[];
  /** 全部指令（助记符、操作码、操作数形态与说明）。 */
  readonly instructions: readonly IsaInstruction[];
  /** 编码一条指令字；字段不做合法性检查（与 v1 行为一致）。 */
  encode(opcode: number, param?: number, imm?: number): number;
  /** 译码并校验保留位；非法编码 valid=false、name='INVALID'。 */
  decode(word: number): DecodedInstruction;
  /** 该字是否为合法的输出指令——编程判题据此把 OUT 记为输出事件。 */
  isOutputInstruction(word: number): boolean;
  /** 两遍扫描汇编：先收集标签再生成指令字；传入 filter 时只接受其指令子集。 */
  assemble(source: string, filter?: InstructionFilter): AssemblyResult;
  /** 把指令字恢复成可编辑源码；非法字或超出 filter 子集则抛错。 */
  disassemble(words: number[], filter?: InstructionFilter): string;
}

const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 通用字段布局引擎：指令字 = Opcode[高位] · Param[中位] · Imm[低位]，
 * 寄存器名为单字符（构成「寄存器, 立即数」的解析正则）。语法与 v1 汇编器完全同构：
 * 注号注释、标签两遍扫描、十进制/0x 十六进制、每程序至多 maxProgramWords 条。
 * v2 若沿用这类布局只需给出指令表；完全不同的语法则直接手写实现 Isa 接口。
 */
export function createFieldIsa(options: {
  key: string;
  name: string;
  wordBits: number;
  opcodeBits: number;
  paramBits: number;
  registers: readonly string[];
  instructions: readonly IsaInstruction[];
  /** 输出指令的助记符（isOutputInstruction 据此判定）。 */
  outputMnemonic: string;
}): Isa {
  const { key, name, wordBits, opcodeBits, paramBits, registers } = options;
  const immBits = wordBits - opcodeBits - paramBits;
  if (![wordBits, opcodeBits, paramBits, immBits].every(bits => Number.isInteger(bits) && bits > 0) || wordBits > 32)
    throw new Error(`${name} 的指令字字段布局无效。`);
  if (!registers.length || registers.some(r => !/^[A-Za-z]$/.test(r)) || registers.length > 2 ** paramBits || new Set(registers).size !== registers.length)
    throw new Error(`${name} 的寄存器名必须是互不相同的单个字母。`);
  const instructions = options.instructions.map(row => ({ ...row, mnemonic: row.mnemonic.toUpperCase() }));
  // 字段布局引擎只认识三段式布局的四种形态；多寄存器形态（rrr/load/branch 等）装不进
  // opcode·param·imm 三段，必须手写实现 Isa 接口（见 content/packs 的 minirv 指令集）。
  const fieldForms: readonly OperandForm[] = ['fixed', 'register-imm', 'byte', 'target'];
  if (instructions.some(row => !fieldForms.includes(row.form)))
    throw new Error(`${name} 的指令 ${instructions.find(row => !fieldForms.includes(row.form))!.mnemonic} 使用了字段布局引擎不支持的操作数形态。`);
  const opcodeMax = 2 ** opcodeBits - 1, paramMax = 2 ** paramBits - 1, immMax = 2 ** immBits - 1;
  const byOpcode = new Map(instructions.map(row => [row.opcode, row]));
  const byName = new Map(instructions.map(row => [row.mnemonic, row]));
  if (instructions.some(row => !Number.isInteger(row.opcode) || row.opcode < 0 || row.opcode > opcodeMax)
    || byOpcode.size !== instructions.length || byName.size !== instructions.length)
    throw new Error(`${name} 的指令表存在重复助记符、重复操作码或越界操作码。`);
  if (!byName.has(options.outputMnemonic.toUpperCase()))
    throw new Error(`${name} 的输出指令 ${options.outputMnemonic} 不在指令表中。`);
  const maxProgramWords = 2 ** immBits;
  const opcodeMask = opcodeMax, wordMax = 2 ** wordBits - 1;
  const registerChoice = new RegExp(`^([${registers.join('')}])\\s*,\\s*(\\S+)$`, 'i');

  const encode = (opcode: number, param = 0, imm = 0): number =>
    ((opcode & opcodeMask) << (paramBits + immBits)) | ((param & paramMax) << immBits) | (imm & immMax);
  const decode = (word: number): DecodedInstruction => {
    const opcode = (word >>> (paramBits + immBits)) & opcodeMask, param = (word >>> immBits) & paramMax, imm = word & immMax;
    const instruction = byOpcode.get(opcode);
    const valid = instruction === undefined ? false
      : instruction.form === 'fixed' ? param === 0 && imm === 0
      : instruction.form === 'register-imm' ? param < registers.length
      : param === 0;
    return { opcode, param, imm, valid, name: instruction?.mnemonic ?? 'INVALID' };
  };
  const isOutputInstruction = (word: number): boolean => {
    const decoded = decode(word);
    return decoded.valid && decoded.name === options.outputMnemonic.toUpperCase();
  };
  // 返回类型注解在 const 上是必须的：TS 5.9.3 对 `const f = (…): never => …` 简写不做
  // 控制流收窄，`if (!x) fail(…)` 之后 x 仍视为可空（0d3f9cf 的 CI 即败在此处）。
  const fail: (line: number, message: string) => never =
    (line, message) => { throw new Error(`第 ${line} 行：${message}`); };
  const byte = (token: string, line: number): number => {
    if (!/^(?:\d+|0x[0-9a-f]+)$/i.test(token)) fail(line, `字节 ${token} 必须为十进制或 0x 十六进制。`);
    const value = Number(token);
    if (!Number.isInteger(value) || value < 0 || value > immMax) fail(line, `字节或地址超出 0–${immMax}。`);
    return value;
  };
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
        const labelKey = label.toLowerCase();
        if (labels.has(labelKey)) fail(line, `标签 ${label} 重复定义。`);
        if (pending.length >= maxProgramWords) fail(line, `标签地址超出 0–${maxProgramWords - 1}。`);
        labels.set(labelKey, pending.length);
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
      const instruction = byName.get(mnemonic);
      if (!instruction) fail(line, `未知指令 ${mnemonic}。`);
      if (filter && !filter.instructions.includes(mnemonic)) fail(line, `${filter.name}不支持指令 ${mnemonic}。`);
      const operand = match[2]?.trim() ?? '';
      let param = 0, imm = 0;
      if (instruction.form === 'register-imm') {
        const args = registerChoice.exec(operand);
        if (!args) fail(line, `${mnemonic} 格式为 ${registers.map(r => `${mnemonic} ${r}, byte`).join(' 或 ')}。`);
        param = registers.indexOf(args[1]!.toUpperCase());
        imm = byte(args[2]!, line);
      } else if (instruction.form === 'byte' || instruction.form === 'target') {
        if (!operand || /[\s,]/.test(operand)) fail(line, `${mnemonic} 需要一个地址。`);
        if (instruction.form === 'target' && identifier.test(operand)) {
          const target = labels.get(operand.toLowerCase());
          if (target === undefined) fail(line, `未知标签 ${operand}。`);
          imm = target;
        } else imm = byte(operand, line);
      } else if (operand) fail(line, `${mnemonic} 不接受参数。`);
      return { address, word: encode(instruction.opcode, param, imm), line, text };
    });
    return { words: listing.map(row => row.word), listing, labels: Object.fromEntries(labels) };
  };
  const disassemble = (words: number[], filter?: InstructionFilter): string => {
    if (words.length > maxProgramWords) throw new Error(`地址 ${maxProgramWords}：程序最多容纳 ${maxProgramWords} 个字。`);
    return words.map((word, address) => {
      const decoded = decode(word);
      if (!Number.isInteger(word) || word < 0 || word > wordMax || !decoded.valid)
        throw new Error(`地址 ${address}：非法指令字 ${String(word)}。`);
      if (filter && !filter.instructions.includes(decoded.name))
        throw new Error(`地址 ${address}：指令字 ${String(word)} 超出${filter.name}支持的指令集。`);
      const form = byName.get(decoded.name)!.form;
      if (form === 'register-imm') return `${decoded.name} ${registers[decoded.param]}, ${decoded.imm}`;
      if (form === 'byte' || form === 'target') return `${decoded.name} ${decoded.imm}`;
      return decoded.name;
    }).join('\n');
  };
  return { key, name, wordBits, maxProgramWords, registers, instructions, encode, decode, isOutputInstruction, assemble, disassemble };
}

/** v1：现役计算机指令集（16 位 = Opcode[15:12] · Param[11:8] · Imm[7:0]，10 条指令）。 */
export const computerIsa: Isa = createFieldIsa({
  key: 'isa-computer-v1', name: '计算机指令集 v1',
  wordBits: 16, opcodeBits: 4, paramBits: 4, registers: ['A', 'B'], outputMnemonic: 'OUT',
  instructions: [
    { mnemonic: 'NOP', opcode: 0, form: 'fixed', effect: '不执行操作' },
    { mnemonic: 'MOVI', opcode: 1, form: 'register-imm', effect: '将立即数写入 A 或 B' },
    { mnemonic: 'ADD', opcode: 2, form: 'fixed', effect: 'A ← A + B' },
    { mnemonic: 'SUB', opcode: 3, form: 'fixed', effect: 'A ← A - B' },
    { mnemonic: 'LOAD', opcode: 4, form: 'byte', effect: 'A ← RAM[地址]' },
    { mnemonic: 'STORE', opcode: 5, form: 'byte', effect: 'RAM[地址] ← A' },
    { mnemonic: 'JMP', opcode: 6, form: 'target', effect: 'PC ← 地址' },
    { mnemonic: 'JZ', opcode: 7, form: 'target', effect: 'Z=1 时 PC ← 地址' },
    { mnemonic: 'OUT', opcode: 8, form: 'fixed', effect: 'Out ← A' },
    { mnemonic: 'HLT', opcode: 9, form: 'fixed', effect: '停机' },
  ],
});

/** 从机器/过滤器解析 ISA：未声明 isa 的机器（含全部旧关卡包）一律落在 v1。 */
export const resolveIsa = (filter?: InstructionFilter): Isa => filter?.isa ?? computerIsa;
