// 跨关卡电路导入：把一份通关证明电路复制进另一关的草稿（钩子 importCircuit 的纯逻辑核心）。
// 规则：目标关的固定端口（INPUT/OUTPUT，38・44 关的 program ROM）原样保留；来源电路中 id、类型、
// 位宽、标签完全一致的节点合并到固定节点，导线改接；关卡端口表已改名或改位宽的旧 INPUT/OUTPUT
// 降级为空节点（BUFFER 直通，端口名保留在标签里），由玩家重新接线；目标关不可用的门（未解锁）
// 与缺失/已删除的组件实例连同相邻导线一并丢弃，并在报告中计数。
import { createCircuit, validateCircuit } from './model';
import { basicGateTypes } from './gates';
import { getLevel } from './levels';
import { createId } from './id';
import type { Circuit, CircuitNode, ComponentLibrary, Wire } from './contracts';

export interface CircuitImportReport {
  /** 导入后草稿中的元件数（不含关卡固定端口；含降级而来的空节点）。 */
  nodes: number;
  /** 导入后的导线数。 */
  wires: number;
  /** 因端口改名/改位宽而降级为空节点的旧端口数。 */
  adaptedPorts: number;
  /** 因目标关不可用而丢弃的元件数（未解锁门型、缺失或已删除组件）。 */
  droppedNodes: number;
}

/** 把 source（通关证明电路）导入 target（目标关草稿，整图替换非固定部分）。结果恒通过完整校验。 */
export function importCircuitIntoLevel(target: Circuit, source: Circuit, library: ComponentLibrary): { circuit: Circuit; report: CircuitImportReport } {
  const level = getLevel(target.levelId);
  if (level.mode === 'program') throw new Error('编程关卡不能导入电路。');
  if (source.levelId === target.levelId) throw new Error('导入来源不能是当前关卡。');
  const fixed = createCircuit(target.levelId).nodes;
  const fixedById = new Map(fixed.map(node => [node.id, node] as const));
  // 组件可用性比照关卡内手动放置的规则：库里有、未删除，且内部（含嵌套组件）用到的门型
  // 全部在本关解锁或属于基础元件——否则 validateCircuit 递归检查会拒绝整个导入结果。
  const componentAllowedCache = new Map<string, boolean>();
  const componentAllowed = (key: string, seen: Set<string> = new Set()): boolean => {
    if (componentAllowedCache.has(key)) return componentAllowedCache.get(key)!;
    if (seen.has(key)) return true; // 环由 validateLibrary 兜底（合法组件库不存在递归环）。
    seen.add(key);
    const definition = library[key];
    let ok = !!definition && !definition.deleted;
    if (ok) for (const node of definition.graph.nodes) {
      if (node.type === 'COMPONENT') { if (!componentAllowed(node.componentKey!, seen)) { ok = false; break; } }
      else if (node.type !== 'INPUT' && node.type !== 'OUTPUT' && !basicGateTypes.includes(node.type) && !level.allowed.includes(node.type)) { ok = false; break; }
    }
    seen.delete(key);
    componentAllowedCache.set(key, ok);
    return ok;
  };
  const usable = (node: CircuitNode): boolean => node.type === 'COMPONENT'
    ? componentAllowed(node.componentKey ?? '')
    : node.type !== 'INPUT' && node.type !== 'OUTPUT'
      && (basicGateTypes.includes(node.type) || level.allowed.includes(node.type));

  const remap = new Map<string, string>(); // 旧节点 id → 结果节点 id（合并到固定端口 / 降级改名）
  const dropped = new Set<string>();
  const imported: CircuitNode[] = [];
  let adaptedPorts = 0, droppedNodes = 0;
  for (const node of source.nodes) {
    const bits = node.bits ?? 1;
    const twin = node.type === 'COMPONENT' ? undefined : fixedById.get(node.id);
    if (twin && twin.type === node.type && (twin.bits ?? 1) === bits && twin.label === node.label) {
      remap.set(node.id, twin.id); // 与固定端口/固定 ROM 完全一致：合并，导线改接到固定节点。
      continue;
    }
    if (node.type === 'INPUT' || node.type === 'OUTPUT') {
      // 关卡端口表已变动（改名/改位宽/移除）：降级为空节点，端口句柄 out/in 与 BUFFER 的 out/in 同名，导线原样转接。
      const id = fixedById.has(node.id) || imported.some(n => n.id === node.id) ? createId('buf') : node.id;
      remap.set(node.id, id);
      imported.push({ id, type: 'BUFFER', label: node.label, bits, position: { x: node.type === 'INPUT' ? node.position.x + 110 : node.position.x - 110, y: node.position.y }, ...(node.note !== undefined ? { note: node.note } : {}) });
      adaptedPorts++;
      continue;
    }
    if (!usable(node)) { dropped.add(node.id); droppedNodes++; continue; }
    const id = fixedById.has(node.id) || imported.some(n => n.id === node.id) ? createId('g') : node.id;
    remap.set(node.id, id);
    imported.push(id === node.id ? node : { ...node, id });
  }
  const wires: Wire[] = source.wires
    .filter(wire => !dropped.has(wire.source) && !dropped.has(wire.target))
    .map(wire => ({ ...wire, source: remap.get(wire.source)!, target: remap.get(wire.target)! }));
  const circuit: Circuit = { ...target, revision: target.revision + 1, nodes: [...fixed, ...imported], wires };
  const error = validateCircuit(circuit, library)[0];
  if (error) throw new Error(`导入结果无效：${error}`);
  return { circuit, report: { nodes: imported.length, wires: wires.length, adaptedPorts, droppedNodes } };
}
