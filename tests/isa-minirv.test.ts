// minirv 指令集的设计钉子：黄金编码字、全 65536 字扫描（对照测试侧独立实现的合法性判定）、
// 标签相对偏移、错误报文、反汇编往返与 InstructionFilter 双闸门。编码规格见
// docs/minirv-design.md 与 content/packs/useful-computer/isa-minirv.ts 的文件头。
import { describe, expect, it } from 'vitest';
import { computerIsa, createFieldIsa } from '../src/isa';
import type { InstructionFilter } from '../src/isa';
import { minirvInstructions, minirvIsa } from '../content/packs/useful-computer/isa-minirv';

/** 测试侧独立复算的合法性判定：按位切片直接实现编码规格，与 minirvIsa.decode 互为对照。 */
const legalName = (word: number): string | null => {
  const major = word >>> 13 & 7, funct3 = word >>> 6 & 7;
  const subtract = word >>> 5 & 1, rs2 = word >>> 2 & 3;
  switch (major) {
    case 0:
      if (word >>> 4 & 1 || word & 3) return null;
      if (funct3 === 0) return subtract ? 'SUB' : 'ADD';
      if (subtract || funct3 === 1 || funct3 === 2 || funct3 === 3) return null;
      if (funct3 === 4) return 'XOR';
      if (funct3 === 5) return rs2 ? null : 'NOT';
      return funct3 === 6 ? 'OR' : 'AND';
    case 1: case 2: case 3: case 5:
      return word >>> 8 & 1 ? null : major === 1 ? 'ADDI' : major === 2 ? 'LB' : major === 3 ? 'SB' : 'JALR';
    case 4:
      return (['BEQ', 'BNE', null, null, null, null, 'BLTU', 'BGEU'] as const)[funct3];
    case 6:
      return word & 7 ? null : 'JAL';
    default:
      if (funct3 === 0) return word >>> 11 & 3 || word & 63 ? null : 'OUT';
      if (funct3 === 1) return (word & 0x1fff) === 0x40 ? 'HLT' : null;
      return null;
  }
};

describe('minirv instruction set', () => {
  it('exposes the designed 17-instruction surface', () => {
    expect(minirvIsa.key).toBe('isa-minirv');
    expect(minirvIsa.name).toBe('minirv 指令集');
    expect(minirvIsa.wordBits).toBe(16);
    expect(minirvIsa.maxProgramWords).toBe(256);
    expect(minirvIsa.registers).toEqual(['x0', 'x1', 'x2', 'x3']);
    expect(minirvInstructions).toEqual(['ADD', 'SUB', 'XOR', 'OR', 'AND', 'NOT', 'ADDI', 'LB', 'SB', 'BEQ', 'BNE', 'BLTU', 'BGEU', 'JALR', 'JAL', 'OUT', 'HLT']);
    expect(minirvIsa.instructions.map(row => row.mnemonic)).toEqual(minirvInstructions);
  });

  it('carries controller-facing encoding strings for the instruction spec table', () => {
    // 指令规范弹窗的「编码」列：主操作码·funct3 与保留位约束，玩家对照它判非法（§4 合法集）。
    expect(minirvIsa.instructions.map(row => row.encoding)).toEqual([
      '000·000 [5]=0', '000·000 [5]=1', '000·100', '000·110', '000·111', '000·101',
      '001 [8]=0', '010 [8]=0', '011 [8]=0', '100·000', '100·001', '100·110', '100·111',
      '101 [8]=0', '110 [2:0]=0', '111·000 其余=0', '111·001 其余=0',
    ]);
    // 位段不许可手抄走样：编码列的主操作码/funct3 必须与 encode 的真实位形一致。
    for (const row of minirvIsa.instructions) {
      const [bits] = row.encoding!.split(' ');
      const [major, funct3] = bits!.split('·');
      const word = minirvIsa.encode(row.opcode, 0, 0);
      expect((word >>> 13) & 7).toBe(Number.parseInt(major!, 2));
      if (funct3 !== undefined) expect((word >>> 6) & 7).toBe(Number.parseInt(funct3, 2));
    }
  });

  it.each([
    ['ADDI x2, x0, 15', 0x300F],   // 黄金字：li x2, 15
    ['ADDI x0, x0, 0', 0x2000],    // NOP 惯用形式
    ['ADDI x1, x0, 0x2a', 0x282a], // 0x 立即数
    ['ADD x1, x2, x3', 0x0c0c],
    ['SUB x3, x1, x2', 0x1a28],
    ['XOR x1, x2, x3', 0x0d0c],
    ['OR x1, x2, x3', 0x0d8c],
    ['AND x1, x2, x3', 0x0dcc],
    ['NOT x1, x2', 0x0d40],
    ['LB x1, 240(x0)', 0x48f0],    // 黄金字：一步直达任意地址
    ['LB x2, 0xF1(x0)', 0x50f1],
    ['SB x2, 5(x1)', 0x7205],
    ['BEQ x1, x2, -3', 0x923d],    // 黄金字：数字即相对偏移
    ['BNE x0, x3, 5', 0x9845],
    ['BLTU x1, x2, 7', 0x9387],
    ['BGEU x1, x2, 7', 0x93c7],
    ['JALR x1, 0(x3)', 0xae00],
    ['JALR x0, 0(x3)', 0xa600],    // 返回惯用形式
    ['JAL x1, 100', 0xcb20],
    ['JAL x0, -4', 0xC7E0],
    ['OUT x2', 0xe400],
    ['HLT', 0xE040],
  ])('assembles %s to %#x', (source, word) => {
    expect(minirvIsa.assemble(source).words).toEqual([word]);
  });

  it('decodes golden words with the documented param/imm packing', () => {
    // param = (F1 << 2) | F2（单寄存器指令除外）；imm 见 isa-minirv.ts 文件头。
    expect(minirvIsa.decode(0x300F)).toEqual({ opcode: 6, param: 8, imm: 15, valid: true, name: 'ADDI' });
    expect(minirvIsa.decode(0x48F0)).toEqual({ opcode: 7, param: 4, imm: 240, valid: true, name: 'LB' });
    expect(minirvIsa.decode(0x0C0C)).toEqual({ opcode: 0, param: 6, imm: 3, valid: true, name: 'ADD' });
    expect(minirvIsa.decode(0x0D40)).toEqual({ opcode: 5, param: 6, imm: 0, valid: true, name: 'NOT' });
    expect(minirvIsa.decode(0x923D)).toEqual({ opcode: 9, param: 9, imm: 61, valid: true, name: 'BEQ' });
    expect(minirvIsa.decode(0xC7E0)).toEqual({ opcode: 14, param: 0, imm: 252, valid: true, name: 'JAL' });
    expect(minirvIsa.decode(0xE200)).toEqual({ opcode: 15, param: 1, imm: 0, valid: true, name: 'OUT' });
    expect(minirvIsa.decode(0xE040)).toEqual({ opcode: 16, param: 0, imm: 0, valid: true, name: 'HLT' });
    expect(minirvIsa.decode(0x0000)).toEqual({ opcode: 0, param: 0, imm: 0, valid: true, name: 'ADD' }); // ADD x0,x0,x0：零填充 ROM 不故障
    expect(minirvIsa.decode(0xE000)).toEqual({ opcode: 15, param: 0, imm: 0, valid: true, name: 'OUT' }); // OUT x0 合法
    expect(minirvIsa.decode(0x0003).valid).toBe(false);   // OP 保留位 [1:0]
    expect(minirvIsa.decode(0x0C1C).valid).toBe(false);   // OP 保留位 [4]
    expect(minirvIsa.decode(0x3100).valid).toBe(false);   // I 型保留位 [8]
    expect(minirvIsa.decode(0x9080).valid).toBe(false);   // 分支 funct3 越界
    expect(minirvIsa.decode(0xC004).valid).toBe(false);   // JAL 保留位 [2:0]
    expect(minirvIsa.decode(0xE080).valid).toBe(false);   // SYSTEM funct3 越界
    expect(minirvIsa.decode(0x0144).valid).toBe(false);   // NOT 的 rs2 必须为 0（0x0144 = NOT x0, x0, rs2=x1）
    expect(minirvIsa.decode(0x0920).valid).toBe(false);   // XOR 却置了减法位 [5]
  });

  it('masks fields in encode like v1 and rejects unknown row indices', () => {
    // 字段不做合法性检查（与 v1 encode 一致）：越界立即数按位掩码。
    expect(minirvIsa.encode(6, 8, 300)).toBe(0x302C);   // 300 & 255 = 44
    expect(minirvIsa.encode(6, 8, -1)).toBe(0x30FF);    // -1 & 255 = 255（自减惯用：+255 ≡ −1）
    expect(() => minirvIsa.encode(17)).toThrow(/未知指令索引 17/);
    expect(() => minirvIsa.encode(-1)).toThrow(/未知指令索引/);
  });

  it('pins the whole 65536-word encoding surface against an independent oracle', () => {
    const counts = new Map<string, number>();
    for (let word = 0; word < 65536; word++) {
      const expected = legalName(word);
      const decoded = minirvIsa.decode(word);
      expect(decoded.valid).toBe(expected !== null);
      expect(decoded.name).toBe(expected ?? 'INVALID');
      if (expected) {
        counts.set(expected, (counts.get(expected) ?? 0) + 1);
        expect(minirvIsa.encode(decoded.opcode, decoded.param, decoded.imm)).toBe(word);
      }
    }
    // 每条指令的合法字数：rd/rs1/rs2/off/imm 各位段的组合数，合计 21845/65536。
    expect(Object.fromEntries(counts)).toEqual({
      ADD: 64, SUB: 64, XOR: 64, OR: 64, AND: 64, NOT: 16,
      ADDI: 4096, LB: 4096, SB: 4096,
      BEQ: 1024, BNE: 1024, BLTU: 1024, BGEU: 1024,
      JALR: 4096, JAL: 1024, OUT: 4, HLT: 1,
    });
  });

  it('resolves branch/jump labels to relative offsets in both directions', () => {
    const source = 'ADDI x1, x0, 3\nBack:\nADDI x1, x1, 255\nBNE x1, x0, Back\nJAL x0, fwd\nHLT\nfwd:\nOUT x1\nHLT';
    expect(minirvIsa.assemble(source).words).toEqual([0x2803, 0x2AFF, 0x827F, 0xC010, 0xE040, 0xE200, 0xE040]);
    // Back 在第 3 行（地址 1），BNE 在地址 2 → 偏移 -1；fwd 在地址 5，JAL 在地址 3 → 偏移 +2。
    expect(minirvIsa.assemble(source).labels).toEqual({ back: 1, fwd: 5 });
  });

  it('keeps comments, labels and listings in v1 style', () => {
    const result = minirvIsa.assemble('; 开始\nstart: ADDI x1, x0, 5 ; 装 5\n OUT x1\n HLT');
    expect(result.words).toEqual([0x2805, 0xE200, 0xE040]);
    expect(result.labels).toEqual({ start: 0 });
    expect(result.listing[0]).toEqual({ address: 0, word: 0x2805, line: 2, text: 'start: ADDI x1, x0, 5 ; 装 5' });
    expect(minirvIsa.assemble(' ; 还没有程序\n')).toEqual({ words: [], listing: [], labels: {} });
  });

  it('round trips all 17 mnemonics through disassembly', () => {
    const everything = [
      'ADD x1, x2, x3', 'SUB x1, x2, x3', 'XOR x1, x2, x3', 'OR x1, x2, x3', 'AND x1, x2, x3', 'NOT x1, x2',
      'ADDI x1, x2, 200', 'LB x1, 240(x0)', 'SB x2, 5(x1)',
      'BEQ x1, x2, -3', 'BNE x1, x2, -3', 'BLTU x1, x2, -3', 'BGEU x1, x2, -3',
      'JALR x1, 0(x3)', 'JAL x0, -4', 'OUT x1', 'HLT',
    ].join('\n');
    const words = minirvIsa.assemble(everything).words;
    expect(words).toEqual([0x0C0C, 0x0C2C, 0x0D0C, 0x0D8C, 0x0DCC, 0x0D40, 0x2CC8, 0x48F0, 0x7205, 0x923D, 0x927D, 0x93BD, 0x93FD, 0xAE00, 0xC7E0, 0xE200, 0xE040]);
    const text = minirvIsa.disassemble(words);
    expect(text).toBe(everything);   // 偏移打符号数，逐行还原
    expect(minirvIsa.assemble(text).words).toEqual(words);
    expect(minirvIsa.disassemble([0x300F, 0x48F0, 0x923D, 0xE040])).toBe('ADDI x2, x0, 15\nLB x1, 240(x0)\nBEQ x1, x2, -3\nHLT');
  });

  it.each([
    'FOO x1',                        // 未知助记符
    'ADD x1, x4, x2',                // 寄存器越界
    'ADD x1, x2',                    // 操作数个数
    'ADDI x1, x2, 256',              // 立即数越界
    'ADDI x1, x2, -1',               // 立即数只允许无符号
    'LB x1, (x0)',                   // 括号寻址缺偏移
    'LB x1, 300(x0)',                // 偏移越界
    'LB x1, 240(x9)',                // 括号寻址基址越界
    'BEQ x1, x2, 40',                // 分支偏移超出 ±32
    'BEQ x0, x0, -33',               // 分支偏移下界
    'JAL x0, 200',                   // 跳转偏移超出 ±128
    'JAL x0, nowhere',               // 未知标签
    'BEQ x1, x2',                    // 分支缺目标
    'OUT',                           // OUT 缺源寄存器
    'HLT x1',                        // HLT 不接受参数
    '1x: HLT',                       // 非法标签名
    'again: HLT\nagain: HLT',        // 标签重复
  ])('rejects %s with a source line number', source => {
    expect(() => minirvIsa.assemble('; 注释\n' + source)).toThrow(/第 \d+ 行/);
  });

  it('reports precise errors on the offending line', () => {
    expect(() => minirvIsa.assemble('; 第一行\n; 第二行\nADDI x1, x2, 256')).toThrow(/第 3 行：立即数超出 0–255。/);
    expect(() => minirvIsa.assemble('ADD x1, X4, x2')).toThrow(/寄存器 X4 必须为 x0–x3。/);
    expect(() => minirvIsa.assemble('JAL x0, absent')).toThrow(/未知标签 absent。/);
    expect(() => minirvIsa.assemble('ADDI x2, x2, -5')).toThrow(/立即数 -5 必须为十进制或 0x 十六进制。/);
    expect(() => minirvIsa.assemble('SB x1, 0(x2')).toThrow(/必须形如 偏移\(基址\)/);
  });

  it('enforces the 256-word program space', () => {
    const full = Array(255).fill('ADD x0, x0, x0').concat('end: HLT').join('\n');
    expect(minirvIsa.assemble(full).words).toHaveLength(256);
    expect(minirvIsa.assemble(full).labels.end).toBe(255);
    expect(() => minirvIsa.assemble(full + '\nADDI x0, x0, 0')).toThrow(/第 257 行/);
    expect(() => minirvIsa.assemble(full + '\nend:')).toThrow(/第 257 行/);
  });

  it('rejects illegal words in disassemble', () => {
    for (const word of [-1, 65536, 0.5, 0x0C1C, 0x3100, 0x9080, 0xC004, 0xE080]) {
      expect(() => minirvIsa.disassemble([word])).toThrow(/地址 0/);
    }
    expect(() => minirvIsa.disassemble(new Array(257).fill(0xE040))).toThrow(/地址 256：程序最多容纳 256 个字。/);
  });

  it('treats every legal OUT word as an output event', () => {
    expect(minirvIsa.isOutputInstruction(0xE000)).toBe(true);   // OUT x0：输出 0 也是事件
    expect(minirvIsa.isOutputInstruction(0xE200)).toBe(true);
    expect(minirvIsa.isOutputInstruction(0xE400)).toBe(true);
    expect(minirvIsa.isOutputInstruction(0xE040)).toBe(false);  // HLT
    expect(minirvIsa.isOutputInstruction(0x300F)).toBe(false);  // ADDI
    expect(minirvIsa.isOutputInstruction(0xE080)).toBe(false);  // 非法 SYSTEM
  });

  it('gates instructions by filter and keeps both ISAs mutually exclusive', () => {
    // 闸门一：关卡声明的指令子集。
    const restricted: InstructionFilter = { name: '受限机', instructions: ['ADDI', 'HLT'] };
    expect(() => minirvIsa.assemble('ADD x1, x2, x3', restricted)).toThrow(/受限机不支持指令 ADD。/);
    expect(minirvIsa.assemble('ADDI x1, x0, 5\nHLT', restricted).words).toEqual([0x2805, 0xE040]);
    expect(() => minirvIsa.disassemble([0x0C0C], restricted)).toThrow(/地址 0：指令字 3084 超出受限机支持的指令集。/);
    // 闸门二：isa 决定语法——两套指令集的助记符互不通用。
    expect(() => computerIsa.assemble('ADDI x1, x0, 5')).toThrow(/未知指令 ADDI/);
    expect(() => computerIsa.assemble('LB x1, 240(x0)')).toThrow(/未知指令 LB/);
    expect(() => minirvIsa.assemble('MOVI A, 5')).toThrow(/未知指令 MOVI/);
    expect(() => minirvIsa.assemble('LOAD 240')).toThrow(/未知指令 LOAD/);
    expect(() => minirvIsa.assemble('JZ done')).toThrow(/未知指令 JZ/);
    // v1 零变化：指令表仍是 10 条，字段引擎拒绝多寄存器形态。
    expect(computerIsa.instructions).toHaveLength(10);
    expect(() => createFieldIsa({
      key: 'isa-bad', name: '坏表', wordBits: 16, opcodeBits: 4, paramBits: 4,
      registers: ['A'], outputMnemonic: 'OUT',
      instructions: [{ mnemonic: 'ADD', opcode: 0, form: 'rrr', effect: '' }],
    })).toThrow(/ADD 使用了字段布局引擎不支持的操作数形态/);
  });
});
