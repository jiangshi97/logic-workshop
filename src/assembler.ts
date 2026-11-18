// 汇编门面：通用两遍汇编算法已随 ISA 抽象移入 isa.ts（createFieldIsa），
// 这里保留旧导入路径，并按传入机器解析其 ISA（未声明的一律是 v1）。纯文本转换，不涉及机器状态。
export type { AssemblyListing, AssemblyResult, InstructionFilter } from './isa';
import { resolveIsa } from './isa';
import type { InstructionFilter } from './isa';

/**
 * Two passes resolve labels; no simulator or machine state participates.
 * 传入 machine 时只接受该机支持的指令子集，越权指令带行号报错。 */
export function assemble(source: string, machine?: InstructionFilter) {
  return resolveIsa(machine).assemble(source, machine);
}

/** 反汇编：用于把已保存的 ROM 字恢复成可编辑源码；遇到非法指令字则抛错。
 *  传入 machine 时，超出该机指令集的字同样报错。 */
export function disassemble(words: number[], machine?: InstructionFilter) {
  return resolveIsa(machine).disassemble(words, machine);
}
