// 教学组件库与参考电路：核心组件与 Builder DSL 已拆到 architectureCore.ts（零关卡依赖，
// 供关卡包机器模块运行时导入而不产生装载循环）；本文件补充三个关卡派生组件
// （fetch=38、memory=41、computer=44，需要 getLevel 的关卡数据）与第 33–44 关参考电路。
// architectureLibrary() 每次返回全新对象，调用方可安全保存/修改自己的副本；
// Builder/dependencyClosure 在此重新导出，公共 API 保持不变。
import type { Circuit, CircuitGraph, ComponentLibrary } from './contracts';
import { getLevel } from './levels';
import { Builder, architectureKey, architectureNames as names, coreArchitectureLibrary, dependencyClosure } from './architectureCore';

export { Builder, dependencyClosure } from './architectureCore';

type Pin = { node: string; port: string };
type Spec = [string, number][];
const key = architectureKey;

function definition(id: string, sourceLevel: number, b: Builder) {
  return { id: `architecture-${id}`, version: 1, name: names[id] ?? id, sourceLevel,
    inputs: b.inputs.map(([id, bits]) => ({ id, label: id, bits })), outputs: b.outputs.map(([id, bits]) => ({ id, label: id, bits })),
    graph: b.graph,
    dependencies: [...new Set(b.graph.nodes.filter(n => n.type === 'COMPONENT').map(n => n.componentKey!))].sort() };
}

function buildLibrary(): ComponentLibrary {
  const library = coreArchitectureLibrary();
  const add = (id: string, sourceLevel: number, b: Builder) => { library[key(id)] = definition(id, sourceLevel, b); };
  // Completed stage graphs remain available as reusable, expandable definitions.
  // The level-44 reference itself still has all CPU blocks visible in its root graph.
  for (const [id, name] of [[38, 'fetch'], [41, 'memory'], [44, 'computer']] as const) {
    const circuit = architectureReferenceCircuit(id), level = getLevel(id);
    const b = new Builder(level.inputPorts.map(p => [p.id, p.bits]), level.outputPorts.map(p => [p.id, p.bits]));
    b.graph = { nodes: circuit.nodes, wires: circuit.wires }; add(name, id, b);
  }
  return library;
}

/** Fresh deterministic definitions; callers may safely save, edit or expand their own copy. */
export function architectureLibrary(): ComponentLibrary { return buildLibrary(); }

const lessonModules: Record<number, string> = { 33: 'addsub', 34: 'alu', 35: 'registers', 36: 'pc', 37: 'decode', 39: 'phase', 40: 'controller', 42: 'output', 43: 'datapath' };

function layoutMachine(graph: CircuitGraph, id: number) {
  const places: Record<string, { x: number; y: number }> = id === 44 ? {
    pc: { x: 280, y: 70 }, program: { x: 560, y: 70 }, 'instruction-register': { x: 840, y: 70 },
    controller: { x: 1120, y: 70 }, phase: { x: 280, y: 430 }, datapath: { x: 760, y: 430 }, memory: { x: 1120, y: 500 },
  } : { pc: { x: 300, y: 100 }, program: { x: 600, y: 100 }, 'instruction-register': { x: 900, y: 100 } };
  let input = 0, output = 0, glue = 0;
  for (const node of graph.nodes) {
    if (places[node.id]) node.position = places[node.id];
    else if (node.type === 'INPUT') node.position = { x: 40, y: 70 + input++ * 150 };
    else if (node.type === 'OUTPUT') {
      const index = output++;
      node.position = id === 44 ? { x: 1490 + Math.floor(index / 5) * 200, y: 70 + index % 5 * 150 }
        : { x: 1200, y: 100 + index * 250 };
    } else {
      const index = glue++;
      // Root glue contains only short gates and a two-bit splitter; wide splitters stay inside modules.
      node.position = { x: 280 + index % 6 * 220, y: 900 + Math.floor(index / 6) * 150 };
    }
  }
}

/** The CPU deliberately exposes its timing, PC, instruction register, ROM, RAM and data path. */
/** 生成某关的参考电路：33–43 关为单个教学模块直连；41 关为 RAM；38/44 关为手工连接的取指/整机图。 */
export function architectureReferenceCircuit(id: number): Circuit {
  const level = getLevel(id), spec = (list: { id: string; bits: number }[]): Spec => list.map(p => [p.id, p.bits]);
  const b = new Builder(spec(level.inputPorts), spec(level.outputPorts));
  if (lessonModules[id]) {
    const block = b.component(lessonModules[id], Object.fromEntries(level.inputPorts.map(p => [p.id, b.pin(p.id)])), 'reference');
    level.outputPorts.forEach(p => b.output(block(p.id), p.id));
  } else if (id === 41) {
    const ram = b.node('RAM', 8, {}, 'memory');
    for (const [port, input] of [['addr', 'Addr'], ['d', 'D'], ['we', 'W'], ['rst', 'R']] as const) b.wire(b.pin(input), ram, port);
    b.output(b.pin(ram, 'q'), 'Q');
  } else if (id === 38 || id === 44) {
    const program = b.node('ROM', 16, { words: [...(level.defaultProgram ?? [])] }, 'program');
    if (id === 38) {
      const pc = b.component('pc', { E: b.pin('E'), Jump: b.pin('Jump'), Target: b.pin('Target'), R: b.pin('R') }, 'pc');
      b.wire(pc('PC'), program, 'addr');
      const ir = b.reg(b.pin(program, 'q'), b.pin('E'), b.pin('R'), 16, 'instruction-register');
      b.output(pc('PC'), 'PC'); b.output(ir, 'IR');
    } else {
      // Connect graph boundaries after allocating them: all state feedback crosses DFFs.
      const phaseId = b.node('COMPONENT', 1, { componentKey: key('phase'), label: names.phase }, 'phase');
      const dataId = b.node('COMPONENT', 1, { componentKey: key('datapath'), label: names.datapath }, 'datapath');
      const irId = b.node('COMPONENT', 1, { componentKey: key('register16'), label: '指令寄存器' }, 'instruction-register');
      const phase = (p: string) => b.pin(phaseId, p), data = (p: string) => b.pin(dataId, p), ir = b.pin(irId, 'Q');
      const ctrl = b.component('controller', { Instruction: ir, Z: data('Z'), Phase: phase('Phase') }, 'controller');
      const haltEvent = b.or(data('Halt'), data('Fault'), b.and(phase('Execute'), b.or(ctrl('Halt'), ctrl('Invalid'))));
      b.wire(b.pin('E'), phaseId, 'E'); b.wire(haltEvent, phaseId, 'Stop'); b.wire(b.pin('R'), phaseId, 'R');
      const pc = b.component('pc', { E: b.and(b.pin('E'), phase('Execute'), b.not(haltEvent)), Jump: data('Jump'), Target: data('Target'), R: b.pin('R') }, 'pc');
      b.wire(pc('PC'), program, 'addr'); b.wire(b.pin(program, 'q'), irId, 'D'); b.wire(b.pin('R'), irId, 'R');
      b.wire(b.and(b.pin('E'), b.equal(b.split(phase('Phase'), 2), 0), b.not(data('Halt'))), irId, 'E');
      const ram = b.node('RAM', 8, {}, 'memory');
      b.wire(data('Addr'), ram, 'addr'); b.wire(data('Store'), ram, 'd'); b.wire(data('MemWrite'), ram, 'we'); b.wire(b.pin('R'), ram, 'rst');
      b.wire(ir, dataId, 'Instruction'); b.wire(b.pin(ram, 'q'), dataId, 'Data');
      b.wire(b.and(b.pin('E'), phase('Execute')), dataId, 'Exec'); b.wire(b.pin('R'), dataId, 'R');
      b.output(pc('PC'), 'PC'); b.output(ir, 'IR'); b.output(phase('Phase'), 'Phase');
      for (const name of ['A', 'B', 'Z', 'Out', 'Halt', 'Fault']) b.output(data(name), name);
      b.output(b.pin(ram, 'q'), 'Memory');
    }
  } else throw new Error(`No architecture reference circuit for lesson ${id}`);
  if (id === 38 || id === 44) layoutMachine(b.graph, id);
  return { levelId: id, revision: 0, ...b.graph };
}
