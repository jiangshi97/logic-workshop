// minirv 机器描述符：把第八章建造的部件登记为编程关可用的目标机器（key 'minirv-927'，
// 通关 927 后解锁）。全部组件用 Builder DSL 生成，键走 useful- 前缀（避开基础目录的
// architecture- 前缀，见 src/levelPack.ts 规则④）；alu6 完整复刻 921 的六运算语义，
// regfile/predecodem/controllerm/datapathm 按 docs/minirv-design.md 的指令集定稿实现
// （x0 恒零的 2R1W 寄存器堆、八主操作码预译码、无标志位的组合比较、PC 相对跳转），
// 整机拓扑逐线镜像第 44 关参考机（phase/pc/指令寄存器/控制器/数据通路/ROM/RAM）。
// 循环防护：本模块（连同包 index）绝不运行时 import 任何依赖 levelPack/levels 的 src 模块
// （levels → levelPack → levelPacks.generated → 包 index 会构成装载期循环）；核心组件与
// Builder DSL 从零依赖的 architectureCore 引入，关卡数据经参数传入而非 getLevel 现查。
import type { Circuit, CircuitGraph, ComponentDefinition, ComponentLibrary, Port } from '../../../src/contracts';
import { Builder, coreArchitectureLibrary, dependencyClosure } from '../../../src/architectureCore';
import type { Level } from '../../../src/levels';
import type { MachineDescriptor } from 'logic-level-api';
import { minirvIsa, minirvInstructions } from './isa-minirv';

/** 本包 idBase 与包内关键关卡号（index.ts 的 idBase 引用此处，保证单一来源）：
 *  alu6 出自包内 1 关（921）、寄存器堆出自 2 关（922）、指令格式出自 3 关（923）、
 *  预译码出自 4 关（924，合法集关炼成后即组件化）、控制器出自 5 关（925）、
 *  数据通路出自 6 关（926）、整机出自 7 关（927）。 */
export const PACK_ID_BASE = 920;
export const PACK_REGFILE_LEVEL = 2, PACK_FORMAT_LEVEL = 3, PACK_VALID_LEVEL = 4,
  PACK_CONTROLLER_LEVEL = 5, PACK_DATAPATH_LEVEL = 6, PACK_COMPUTER_LEVEL = 7;

type Pin = { node: string; port: string };
type Spec = [string, number][];
const packKey = (id: string) => `useful-${id}@1`;
const portsOf = (spec: Spec): Port[] => spec.map(([id, bits]) => ({ id, label: id, bits }));

/** 包组件节点：与 Builder.component 同构，但引用 useful- 键；返回节点 id（个别端口需要延后连线）。 */
const packNode = (b: Builder, id: string, name: string, inputs: Record<string, Pin>, requestedId?: string) => {
  const nodeId = b.node('COMPONENT', 1, { componentKey: packKey(id), label: name }, requestedId);
  Object.entries(inputs).forEach(([port, source]) => b.wire(source, nodeId, port));
  return nodeId;
};
/** packNode 的常用形态：返回按端口名取引脚的访问器。 */
const packComponent = (b: Builder, id: string, name: string, inputs: Record<string, Pin>, requestedId?: string) => {
  const nodeId = packNode(b, id, name, inputs, requestedId);
  return (port: string): Pin => ({ node: nodeId, port });
};

const packDefinition = (id: string, name: string, sourceLevel: number, b: Builder): ComponentDefinition => ({
  id: `useful-${id}`, version: 1, name, sourceLevel,
  inputs: portsOf(b.inputs), outputs: portsOf(b.outputs), graph: b.graph,
  dependencies: [...new Set(b.graph.nodes.filter(n => n.type === 'COMPONENT').map(n => n.componentKey!))].sort(),
});

const NAMES = {
  alu6: '六运算 ALU', regfile: '四寄存器堆', predecodem: 'minirv 预译码',
  controllerm: 'minirv 控制器', datapathm: 'minirv 数据通路',
};

/** 六运算 ALU（921 的门级语义组件化）：Op 0–5 = 加/减/AND/XOR/OR/NOT A，非法 Op 输出全零、
 *  Carry/Borrow 为 0、Z 为 0——与 921 的判题公式逐位一致。 */
function buildAlu6(): Builder {
  const b = new Builder([['A', 8], ['B', 8], ['Op', 4]], [['Y', 8], ['Carry', 1], ['Borrow', 1], ['Z', 1]]);
  const [o0, o1, o2, o3] = b.split(b.pin('Op'), 4);
  const n0 = b.not(o0), n1 = b.not(o1), n2 = b.not(o2), n3 = b.not(o3);
  // Op 的 bit0 同时充当 addsub 的 Sub：Op=0/1 经同一加法器得到加/减，Op≥2 时 Sub 位为 0/1 不影响
  // ——AND(2)/XOR(3) 的 bit0=0/1 只是给加法器多馈一次输入，反正只有 oneHot 命中才被选出。
  const arithmetic = b.component('addsub', { A: b.pin('A'), B: b.pin('B'), Sub: o0 });
  const candidates = [
    arithmetic('Y'), arithmetic('Y'), // Op=0 加 / Op=1 减（同一加法器，Sub 已随 bit0 切换）
    b.gate('AND', b.pin('A'), b.pin('B'), 8), b.gate('XOR', b.pin('A'), b.pin('B'), 8),
    b.gate('OR', b.pin('A'), b.pin('B'), 8), b.not(b.pin('A'), 8),
  ];
  const oneHot = [
    b.and(n0, n1, n2, n3), // Op=0 加
    b.and(o0, n1, n2, n3), // Op=1 减
    b.and(n0, o1, n2, n3), // Op=2 AND
    b.and(o0, o1, n2, n3), // Op=3 XOR
    b.and(n0, n1, o2, n3), // Op=4 OR
    b.and(o0, n1, o2, n3), // Op=5 NOT
  ];
  // 非法 Op（≥6）时全部 one-hot 为 0 → Y 归零，Carry/Borrow/Z 随之归零，无需显式分支。
  const orAll = (signals: Pin[]): Pin => signals.reduce((acc, sel) => b.gate('OR', acc, sel));
  const mask = (bit: Pin): Pin => b.join(Array.from({ length: 8 }, () => bit));
  const y = oneHot.reduce((acc, sel, index) => b.gate('OR', acc, b.gate('AND', candidates[index], mask(sel), 8), 8), b.constant(0, 8));
  b.output(y, 'Y');
  b.output(b.gate('AND', arithmetic('Carry'), oneHot[0]), 'Carry');
  b.output(b.gate('AND', arithmetic('Borrow'), oneHot[1]), 'Borrow');
  b.output(b.gate('AND', b.zero(y, 8), orAll(oneHot)), 'Z');
  return b;
}

/** 四寄存器堆（922 的门级语义组件化）：2R1W + x0 恒零。写口按 WAddr 译码使能（0 号断路），
 *  两个读口是 4:1 选择树，下标 0 直接接常量 0——x0 不占存储，读恒得 0、写自动丢弃。 */
function buildRegfile(): Builder {
  const b = new Builder([['D', 8], ['WAddr', 2], ['WEn', 1], ['RAddr1', 2], ['RAddr2', 2], ['R', 1]],
    [['Rs1', 8], ['Rs2', 8], ['x1', 8], ['x2', 8], ['x3', 8]]);
  const [w0, w1] = b.split(b.pin('WAddr'), 2);
  const write = b.pin('WEn');
  // 实体寄存器命名为 xN-cell：节点 id 不能与同名 OUTPUT 端口（xN）冲突（refs 按节点 id 索引）。
  const x1 = b.reg(b.pin('D'), b.and(write, w0, b.not(w1)), b.pin('R'), 8, 'x1-cell');
  const x2 = b.reg(b.pin('D'), b.and(write, b.not(w0), w1), b.pin('R'), 8, 'x2-cell');
  const x3 = b.reg(b.pin('D'), b.and(write, w0, w1), b.pin('R'), 8, 'x3-cell');
  b.output(x1, 'x1'); b.output(x2, 'x2'); b.output(x3, 'x3');
  // 4:1 读口：低位在 (常量零, x1) 与 (x2, x3) 之间选，高位再合并；0 号位恒为零。
  const read = (address: Pin): Pin => {
    const [a0, a1] = b.split(address, 2);
    return b.mux(b.mux(b.constant(0, 8), x1, a0, 8), b.mux(x2, x3, a0, 8), a1, 8);
  };
  b.output(read(b.pin('RAddr1')), 'Rs1');
  b.output(read(b.pin('RAddr2')), 'Rs2');
  return b;
}

/** minirv 预译码（924 合法指令集关的成品，925 控制器的积木）：切出 imm8=[7:0] 与八个主操作码
 *  独热 MAJ0–MAJ7，并按设计文档 §4 的非法全集给出 Valid——没有未知操作码，非法性全由 funct3
 *  与保留位承载（合法字共 21845 个 = 65535/3，零填充字 0x0000 = ADD x0,x0,x0 也合法）。 */
function buildPredecodem(): Builder {
  const b = new Builder([['Instruction', 16]],
    [['Imm8', 8], ['Valid', 1], ...Array.from({ length: 8 }, (_, i): [string, number] => [`MAJ${i}`, 1])]);
  const bits = b.split(b.pin('Instruction'), 16);
  // 位序约定：split/join/equal 都是 LSB-first（数组下标 0 = 低位）——手写切片必须按低位在前列。
  const major = [bits[13], bits[14], bits[15]];
  const f1 = [bits[11], bits[12]], f2 = [bits[9], bits[10]], funct3 = [bits[6], bits[7], bits[8]];
  const low6 = bits.slice(0, 6), low3 = bits.slice(0, 3), low2 = bits.slice(0, 2), rs2 = [bits[3], bits[2]];
  b.output(b.join(bits.slice(0, 8)), 'Imm8');
  const maj = Array.from({ length: 8 }, (_, n) => b.equal(major, n));
  maj.forEach((signal, n) => b.output(signal, `MAJ${n}`));
  const f3 = (n: number) => b.equal(funct3, n);
  const allZero = (list: Pin[]): Pin => b.not(b.or(...list));
  // §4 逐行：OP 的 [4]/[1:0] 保留 0，funct3 只取 000(加减)/100/101/110/111，funct3≠000 时 [5] 保留 0，NOT 还要求 rs2=00。
  const major0 = b.and(allZero([...low2, bits[4]]), b.or(
    f3(0),                                                              // ADD/SUB：[5] 是加减选择，不约束
    b.and(b.or(f3(4), f3(6), f3(7)), b.not(bits[5])),                   // XOR/OR/AND
    b.and(f3(5), b.not(bits[5]), allZero(rs2))));                       // NOT
  const immLegal = b.not(bits[8]);                                      // ADDI/LB/SB/JALR：[8] 保留 0
  const branchLegal = b.or(f3(0), f3(1), f3(6), f3(7));                // BRANCH：funct3 只取 RV32I 分支真值
  const jalLegal = allZero(low3);                                       // JAL：[2:0] 保留 0
  const outWord = b.and(f3(0), allZero(f1), allZero(low6));            // OUT：源在 F2，其余位 0
  const hltWord = b.and(f3(1), allZero(f1), allZero(f2), allZero(low6));
  b.output(b.or(b.and(maj[0], major0), b.and(maj[1], immLegal), b.and(maj[2], immLegal),
    b.and(maj[3], immLegal), b.and(maj[4], branchLegal), b.and(maj[5], immLegal),
    b.and(maj[6], jalLegal), b.and(maj[7], b.or(outWord, hltWord))), 'Valid');
  return b;
}

/** minirv 控制器（925）：预译码 + funct3/[5] 自切。全部控制信号在 Phase=2 且合法时有效
 *  （Invalid=¬Valid 不门控）；没有标志位——分支比较用的 Z/Borrow 由数据通路从 ALU 组合馈入，
 *  因此 BEQ/BNE 看差值是否为零、BLTU/BGEU 看减法借位。ALUOp 的 funct3→Op 映射见设计文档 §5。 */
function buildControllerm(): Builder {
  const b = new Builder([['Instruction', 16], ['Phase', 2], ['Z', 1], ['Borrow', 1]],
    [['RegWrite', 1], ['ALUOp', 4], ['ImmSel', 1], ['MemWrite', 1], ['MemRead', 1],
      ['Jump', 1], ['Link', 1], ['OutWrite', 1], ['Halt', 1], ['Invalid', 1]]);
  const d = packComponent(b, 'predecodem', NAMES.predecodem, { Instruction: b.pin('Instruction') });
  const bits = b.split(b.pin('Instruction'), 16);
  const funct3 = [bits[6], bits[7], bits[8]];
  const active = b.and(b.equal(b.split(b.pin('Phase'), 2), 2), d('Valid'));
  const maj = (n: number) => d(`MAJ${n}`);
  const f3 = (n: number) => b.equal(funct3, n);
  // 各指令独热：MAJn ∧ 专属 funct3/[5] 特征（Valid 已保证合法指令恰好命中一条）。
  const OP = maj(0), ADD = b.and(OP, f3(0), b.not(bits[5])), SUB = b.and(OP, f3(0), bits[5]),
    XOR = b.and(OP, f3(4)), NOT = b.and(OP, f3(5)), OR = b.and(OP, f3(6)), AND = b.and(OP, f3(7)),
    ADDI = maj(1), LB = maj(2), SB = maj(3),
    BEQ = b.and(maj(4), f3(0)), BNE = b.and(maj(4), f3(1)),
    BLTU = b.and(maj(4), f3(6)), BGEU = b.and(maj(4), f3(7)),
    JALR = maj(5), JAL = maj(6), OUT = b.and(maj(7), f3(0)), HLT = b.and(maj(7), f3(1));
  const controls: Record<string, Pin> = {
    RegWrite: b.or(ADD, SUB, XOR, OR, AND, NOT, ADDI, LB, JALR, JAL),  // 六条 OP 运算与四条要写回的格式指令
    MemWrite: SB, MemRead: LB, OutWrite: OUT, Halt: HLT,
    Link: b.or(JAL, JALR),                                            // 写回值取 PC+1（调用返回）
    ImmSel: b.or(ADDI, LB, SB, JALR),                                 // ALU 的 B 改吃 imm8
    Jump: b.or(JAL, JALR, b.and(BEQ, b.pin('Z')), b.and(BNE, b.not(b.pin('Z'))),
      b.and(BLTU, b.pin('Borrow')), b.and(BGEU, b.not(b.pin('Borrow')))),
  };
  Object.entries(controls).forEach(([name, signal]) => b.output(b.and(active, signal), name));
  // ALUOp = Op 0–5 的位拆：bit0 减/异或/取反与四条分支（差值比较），bit1 与/异或，bit2 或/取反。
  b.output(b.join([
    b.and(active, b.or(SUB, XOR, NOT, BEQ, BNE, BLTU, BGEU)),
    b.and(active, b.or(AND, XOR)),
    b.and(active, b.or(OR, NOT)),
    b.constant(0),
  ]), 'ALUOp');
  b.output(b.not(d('Valid')), 'Invalid');
  return b;
}

/** minirv 数据通路（926）：比 v1 多一个 PC 入口——分支/JAL 的相对目标加法器与 JAL/JALR 的
 *  链接值（PC+1）都从它来。没有标志位：控制器吃的是本次减法的组合 Z/Borrow；rs2 读址随格式
 *  切换（OP 在 [3:2]，分支的 rs2 与 SB 的存数在 F1）。 */
function buildDatapathm(): Builder {
  const b = new Builder([['Instruction', 16], ['Data', 8], ['PC', 8], ['Exec', 1], ['R', 1]],
    [['x1', 8], ['x2', 8], ['x3', 8], ['Out', 8], ['Halt', 1], ['Fault', 1], ['Jump', 1],
      ['Target', 8], ['Addr', 8], ['Store', 8], ['MemWrite', 1], ['MemRead', 1]]);
  const halt = b.dff(1, b.pin('R'), 'halt-state'), fault = b.dff(1, b.pin('R'), 'fault-state');
  const fields = packComponent(b, 'predecodem', NAMES.predecodem, { Instruction: b.pin('Instruction') }, 'fields');
  const bits = b.split(b.pin('Instruction'), 16);
  const link = b.component('increment8', { A: b.pin('PC') })('Y');   // PC+1：JAL/JALR 的返回地址
  const rs2F1 = b.or(fields('MAJ3'), fields('MAJ4'));                // 分支的 rs2 与 SB 的存数都在 F1
  // 寄存器地址切片一律 LSB-first：F2=[10:9]、[3:2]、F1=[12:11] 的低位在数组下标 0。
  const rs2Addr = b.mux(b.join([bits[2], bits[3]]), b.join([bits[11], bits[12]]), rs2F1, 2);
  const regsId = packNode(b, 'regfile', NAMES.regfile, {
    WAddr: b.join([bits[11], bits[12]]),   // rd = F1（x0 由写使能译码断路）
    RAddr1: b.join([bits[9], bits[10]]),   // rs1 = F2
    RAddr2: rs2Addr,
    R: b.pin('R'),
  }, 'registers');
  const regs = (port: string): Pin => ({ node: regsId, port });
  // ALU 的 A=rs1 固定；B（rs2/imm8）与 Op 由控制器馈入——构造顺序与信号流向无关
  //（ALUOp/ImmSel 只由指令位决定，Z/Borrow 回馈在门级无环）。
  const aluId = packNode(b, 'alu6', NAMES.alu6, { A: regs('Rs1') }, 'alu');
  const alu = (port: string): Pin => ({ node: aluId, port });
  const ctrl = packComponent(b, 'controllerm', NAMES.controllerm,
    { Instruction: b.pin('Instruction'), Z: alu('Z'), Borrow: alu('Borrow'), Phase: b.constant(2, 2) }, 'controller');
  b.wire(b.mux(regs('Rs2'), fields('Imm8'), ctrl('ImmSel'), 8), aluId, 'B');
  b.wire(ctrl('ALUOp'), aluId, 'Op');
  const enabled = b.and(b.pin('Exec'), b.not(halt.q)), active = b.and(enabled, b.not(ctrl('Invalid')));
  b.wire(b.or(halt.q, b.and(enabled, b.or(ctrl('Halt'), ctrl('Invalid')))), halt.id, 'd');
  b.wire(b.or(fault.q, b.and(enabled, ctrl('Invalid'))), fault.id, 'd');
  // 写总线：ALU 结果 / 链接值（Link）/ LB 数据（MemRead）；RegWrite 门控写使能，x0 天然丢弃。
  const writeBus = b.mux(b.mux(alu('Y'), link, ctrl('Link'), 8), b.pin('Data'), ctrl('MemRead'), 8);
  b.wire(writeBus, regsId, 'D');
  b.wire(b.and(active, ctrl('RegWrite')), regsId, 'WEn');
  // 跳转目标：分支（MAJ4=1）选符号扩展的 off6=[5:0]，JAL 选 [10:3]；JALR 复用 ALU 的 rs1+imm8。
  const offset = b.mux(
    b.join(bits.slice(3, 11)),                                                    // JAL 的 off8=[10:3]
    b.join([bits[0], bits[1], bits[2], bits[3], bits[4], bits[5], bits[5], bits[5]]),  // off6 符号扩展
    fields('MAJ4'), 8);
  const adder = b.component('adder8', { A: b.pin('PC'), B: offset, Cin: b.constant(0) });
  const target = b.mux(adder('Y'), alu('Y'), fields('MAJ5'), 8);   // JALR 的目标是 rs1+imm
  const output = b.component('output', { D: regs('Rs1'), Write: b.and(active, ctrl('OutWrite')), R: b.pin('R') }, 'output-port');
  for (const [id, signal] of Object.entries({
    x1: regs('x1'), x2: regs('x2'), x3: regs('x3'),
    Out: output('Out'), Halt: halt.q, Fault: fault.q,
    Jump: b.and(active, ctrl('Jump')), Target: target, Addr: alu('Y'), Store: regs('Rs2'),
    MemWrite: b.and(active, ctrl('MemWrite')), MemRead: b.and(active, ctrl('MemRead')),
  })) b.output(signal, id);
  return b;
}

/** 包组件全库：五个 minirv 组件，sourceLevel 即各自“出身”的关卡（组件自其后关卡起可复用）。 */
function packComponents(): ComponentDefinition[] {
  return [
    packDefinition('alu6', NAMES.alu6, PACK_ID_BASE + 1, buildAlu6()),
    packDefinition('regfile', NAMES.regfile, PACK_ID_BASE + PACK_REGFILE_LEVEL, buildRegfile()),
    packDefinition('predecodem', NAMES.predecodem, PACK_ID_BASE + PACK_VALID_LEVEL, buildPredecodem()),
    packDefinition('controllerm', NAMES.controllerm, PACK_ID_BASE + PACK_CONTROLLER_LEVEL, buildControllerm()),
    packDefinition('datapathm', NAMES.datapathm, PACK_ID_BASE + PACK_DATAPATH_LEVEL, buildDatapathm()),
  ];
}

/** 整机的固定接口（927 关卡 JSON 的端口必须与此逐项相同；比 v1 机器多 x1–x3、少 A/B/Z）。 */
const MACHINE_INPUTS: Spec = [['E', 1], ['R', 1]];
const MACHINE_OUTPUTS: Spec = [['PC', 8], ['IR', 16], ['Phase', 2], ['x1', 8], ['x2', 8], ['x3', 8],
  ['Out', 8], ['Halt', 1], ['Fault', 1], ['Memory', 8]];

/** 整机布局：与第 44 关参考机同款（位置纯展示元数据，不参与机器识别与判题）。 */
function layoutMachine(graph: CircuitGraph) {
  const places: Record<string, { x: number; y: number }> = {
    pc: { x: 280, y: 70 }, program: { x: 560, y: 70 }, 'instruction-register': { x: 840, y: 70 },
    controller: { x: 1120, y: 70 }, phase: { x: 280, y: 430 }, datapath: { x: 760, y: 430 }, memory: { x: 1120, y: 500 },
  };
  let input = 0, output = 0, glue = 0;
  for (const node of graph.nodes) {
    if (places[node.id]) node.position = places[node.id];
    else if (node.type === 'INPUT') node.position = { x: 40, y: 70 + input++ * 150 };
    else if (node.type === 'OUTPUT') {
      const index = output++;
      node.position = { x: 1490 + Math.floor(index / 5) * 200, y: 70 + index % 5 * 150 };
    } else {
      const index = glue++;
      node.position = { x: 280 + index % 6 * 220, y: 900 + Math.floor(index / 6) * 150 };
    }
  }
}

/** minirv 整机：取指/译码/执行三阶段 CPU，拓扑逐线镜像第 44 关参考机；words 为 ROM 程序（编程时为空）。 */
function wholeMachine(words: number[]): CircuitGraph {
  const b = new Builder(MACHINE_INPUTS, MACHINE_OUTPUTS);
  const program = b.node('ROM', 16, { words: [...words] }, 'program');
  // 与第 44 关相同：先分配图边界再连线，全部状态反馈都跨 DFF。
  const phaseId = b.node('COMPONENT', 1, { componentKey: 'architecture-phase@1', label: '三阶段时序' }, 'phase');
  const dataId = b.node('COMPONENT', 1, { componentKey: packKey('datapathm'), label: NAMES.datapathm }, 'datapath');
  const irId = b.node('COMPONENT', 1, { componentKey: 'architecture-register16@1', label: '指令寄存器' }, 'instruction-register');
  const phase = (p: string): Pin => b.pin(phaseId, p), data = (p: string): Pin => b.pin(dataId, p), ir = b.pin(irId, 'Q');
  // 整机控制器实例只消费 Halt/Invalid 组合停机事件（Z/Borrow 接常量零即可）；真正的
  // Jump/Target 来自数据通路内部的控制器——Z/Borrow 在那里从 ALU 组合馈入，与 v1 双控制器同款。
  const ctrl = packComponent(b, 'controllerm', NAMES.controllerm,
    { Instruction: ir, Z: b.constant(0), Borrow: b.constant(0), Phase: phase('Phase') }, 'controller');
  const haltEvent = b.or(data('Halt'), data('Fault'), b.and(phase('Execute'), b.or(ctrl('Halt'), ctrl('Invalid'))));
  b.wire(b.pin('E'), phaseId, 'E'); b.wire(haltEvent, phaseId, 'Stop'); b.wire(b.pin('R'), phaseId, 'R');
  const pc = b.component('pc', { E: b.and(b.pin('E'), phase('Execute'), b.not(haltEvent)), Jump: data('Jump'), Target: data('Target'), R: b.pin('R') }, 'pc');
  b.wire(pc('PC'), program, 'addr'); b.wire(b.pin(program, 'q'), irId, 'D'); b.wire(b.pin('R'), irId, 'R');
  b.wire(b.and(b.pin('E'), b.equal(b.split(phase('Phase'), 2), 0), b.not(data('Halt'))), irId, 'E');
  const ram = b.node('RAM', 8, {}, 'memory');
  b.wire(data('Addr'), ram, 'addr'); b.wire(data('Store'), ram, 'd'); b.wire(data('MemWrite'), ram, 'we'); b.wire(b.pin('R'), ram, 'rst');
  b.wire(ir, dataId, 'Instruction'); b.wire(b.pin(ram, 'q'), dataId, 'Data'); b.wire(pc('PC'), dataId, 'PC');
  b.wire(b.and(b.pin('E'), phase('Execute')), dataId, 'Exec'); b.wire(b.pin('R'), dataId, 'R');
  b.output(pc('PC'), 'PC'); b.output(ir, 'IR'); b.output(phase('Phase'), 'Phase');
  for (const name of ['x1', 'x2', 'x3', 'Out', 'Halt', 'Fault']) b.output(data(name), name);
  b.output(b.pin(ram, 'q'), 'Memory');
  layoutMachine(b.graph);
  return b.graph;
}

/** 基础教学组件 + 包组件的合并库（dependencyClosure 的输入；回调内使用，模块装载期零求值）。 */
function packBank(): ComponentLibrary {
  const library = coreArchitectureLibrary();
  for (const definition of packComponents()) library[`${definition.id}@${definition.version}`] = definition;
  return library;
}

/** 通关 927 后解锁的编程机器：minirv 指令集 + 六运算 ALU 的整机（sourceLevel 写包内编号，
 *  装载时翻译为全局 927）。与核心 computer44 不同，这里不做编程关守卫——machineKeyOf 只对
 *  编程关调用。 */
export const minirvMachine: MachineDescriptor = {
  key: 'minirv-927', name: 'minirv 计算机', sourceLevel: PACK_COMPUTER_LEVEL,
  isa: minirvIsa, instructions: minirvInstructions,
  circuit: levelId => ({ levelId, revision: 0, ...wholeMachine([]) }),
  library: () => dependencyClosure(packBank(), wholeMachine([])),
};

/** 923 指令格式的参考电路：predecodem 的解剖台——只切位段与八主操作码独热，不含 Valid。
 *  位序与切片约定逐字照抄 buildPredecodem（LSB-first）；funct3 是 3 位字段，按数值展示在
 *  4 位总线上（模型只支持 1/2/4/8/16 位端口），最高位补零。 */
function buildFormatFields(): Builder {
  const b = new Builder([['Instruction', 16]],
    [['F1', 2], ['F2', 2], ['Funct3', 4], ['Imm8', 8],
      ...Array.from({ length: 8 }, (_, i): [string, number] => [`MAJ${i}`, 1])]);
  const bits = b.split(b.pin('Instruction'), 16);
  const major = [bits[13], bits[14], bits[15]];
  b.output(b.join([bits[11], bits[12]]), 'F1');
  b.output(b.join([bits[9], bits[10]]), 'F2');
  b.output(b.join([bits[6], bits[7], bits[8], b.constant(0)]), 'Funct3');
  b.output(b.join(bits.slice(0, 8)), 'Imm8');
  Array.from({ length: 8 }, (_, n) => b.equal(major, n))
    .forEach((signal, n) => b.output(signal, `MAJ${n}`));
  return b;
}

/** 922–927 的参考电路（tests/fixtures 的判题夹具）：寄存器堆/合法指令集/控制器/数据通路为
 *  单组件直连（同第 35/40/43 关模式；合法集关的 Valid 参考直接复用预译码组件），指令格式
 *  关是切片组合电路，整机装上关卡 defaultProgram。关卡数据由调用方传入
 *  （包模块不反向依赖关卡目录）。 */
export function packReferenceCircuit(level: Level): Circuit {
  const levelId = level.id;
  const spec = (list: Port[]): Spec => list.map(p => [p.id, p.bits]);
  const localId = levelId - PACK_ID_BASE;
  if (localId === PACK_COMPUTER_LEVEL)
    return { levelId, revision: 0, ...wholeMachine([...(level.defaultProgram ?? [])]) };
  if (localId === PACK_FORMAT_LEVEL)
    return { levelId, revision: 0, ...buildFormatFields().graph };
  if (localId !== PACK_REGFILE_LEVEL && localId !== PACK_VALID_LEVEL && localId !== PACK_CONTROLLER_LEVEL && localId !== PACK_DATAPATH_LEVEL)
    throw new Error(`useful-computer 关卡 ${levelId} 没有参考电路。`);
  const blockId = localId === PACK_REGFILE_LEVEL ? 'regfile' as const
    : localId === PACK_VALID_LEVEL ? 'predecodem' as const
      : localId === PACK_CONTROLLER_LEVEL ? 'controllerm' as const : 'datapathm' as const;
  const b = new Builder(spec(level.inputPorts), spec(level.outputPorts));
  const block = packComponent(b, blockId, NAMES[blockId],
    Object.fromEntries(level.inputPorts.map(p => [p.id, b.pin(p.id)])), 'reference');
  level.outputPorts.forEach(p => b.output(block(p.id), p.id));
  return { levelId, revision: 0, ...b.graph };
}
