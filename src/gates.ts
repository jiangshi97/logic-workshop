// 门型清单的唯一权威：领域模型（model）与关卡编写 API（levelSpec）共同引用的叶子常量。
import type { GateType } from './contracts';

export const gateTypes: GateType[] = ['NAND', 'NOT', 'AND', 'OR', 'XOR', 'XNOR', 'CONST', 'SPLIT', 'JOIN', 'DFF', 'ROM', 'RAM', 'BUFFER', 'CONSTN'];

/** 基础元件：空节点（直通 BUFFER）与多位常量（CONSTN）。语义上是接线工具而非逻辑门，
 *  不参与关卡解锁——任何关卡（含 allowed 为空的纯导线关）都可放置，也永远可从画布删除。 */
export const basicGateTypes: GateType[] = ['BUFFER', 'CONSTN'];
