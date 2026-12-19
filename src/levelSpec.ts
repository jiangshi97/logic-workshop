// 关卡编写 API：声明式 LevelSpec（JSON 兼容）的运行时校验与编译。
// 一份 spec 数据即可描述任意模式的关卡：文案、端口、可用门型、提示与期望值全部是数据；
// compileLevelSpec 把它编译成内部 Level——组合关期望来自表达式/真值表，时序关期望预填在帧里，
// 编程关用例进入注册表供 programmingSpec 查询。基础 57 关由 content/levels/*.json 描述，
// 新增关卡走 content/packs/ 关卡包（包内 JSON 同构，另可挂生成器/钩子等包内 TS 扩展点）；
// 海量穷举数据（时序帧/公开用例）以命名生成器引用（levelGenerators.ts）在编译期展开，JSON 保持小体积；
// defineLevel 是 TS 逃生门（同样走本编译器），供需要在代码里组装 spec 的场景。
import type { GateType, Inputs, Outputs, Port, TestSequence } from './contracts';
import type { Level } from './levels';
import type { ProgramCase } from './programmingSpec';
import { compileExpression } from './levelExpr';
import { gateTypes } from './gates';
import { findCaseGenerator, findScenarioGenerator, LEVEL_HOOK_KEYS, resolveCaseGenerator, resolveScenarioGenerator, type LevelHooks, type LevelPack } from './levelPack';
import type { GeneratorContext } from './levelGenerators';

/** 编译上下文：关卡包目录装载时传入（包键/包内编号/包清单），测试也可用假包清单注入。 */
export interface CompileContext {
  pack?: string;
  localId?: number;
  packs?: readonly LevelPack[];
}

/** 门类型解锁表：[门型, 首次可用关卡]，仅对第 1–20 关的组合关卡有推导意义。 */
export const gateUnlocks: [GateType, number][] = [
  ['NAND', 2], ['NOT', 4], ['AND', 5], ['OR', 6], ['XOR', 7], ['XNOR', 8],
  ['SPLIT', 11], ['JOIN', 11], ['CONST', 19],
];

export interface TruthTableRow { inputs: Record<string, number>; outputs: Record<string, number>; }
export interface CombinationalSpec {
  /** 每个输出端口一条整数表达式（见 levelExpr）；与 truthTable 二选一。 */
  expect?: Record<string, string>;
  truthTable?: TruthTableRow[];
  /** 公开测试集：手写数组或 `"generator"` 引用（src/levelGenerators.ts）；缺省时判题穷举全部输入组合。 */
  cases?: Record<string, number>[] | { generator: string };
  /** 本关教学所依托的目标计算机（machines.ts 注册表键）：指令参考表等 ISA 展示按它的指令集进行。
   *  与 sequential.machine/program.machine 形状一致——组合关同样可能围绕指令编码出题（如控制器）。 */
  machine?: string;
}
export interface ScenarioSpec {
  /** 缺省自动生成 level-N-scenario-K。 */
  id?: string;
  label: string;
  /** 本场景预置的 ROM 指令字（最多 256 个 16 位字），供取指/整机关卡逐场景换程序。 */
  program?: number[];
  steps: { inputs: Record<string, number>; tick?: boolean; expected: Record<string, number> }[];
}
export interface SequentialSpec {
  /** 手写场景，适合步数可控的新关卡；与 generator 二选一。 */
  scenarios?: ScenarioSpec[];
  /** 命名场景生成器（src/levelGenerators.ts）：编译期展开穷举帧，保持 JSON 小体积。 */
  generator?: string;
  /** 本关教学所依托的目标计算机（machines.ts 注册表键）：指令参考表等 ISA 展示按它的指令集进行。
   *  与 program.machine 形状一致；缺省展示 v1（computerIsa）。 */
  machine?: string;
}
export interface ProgramCaseSpec {
  id?: string;
  label: string;
  /** 地址（"0"–"255"字符串键）到字节的映射。 */
  memory: Record<string, number>;
  expectedOutput: number[];
  maxCycles: number;
  expectedMemory?: Record<string, number>;
}
export interface ProgramSpec {
  cases: ProgramCaseSpec[];
  referenceSource?: string;
  /** 绑定的目标计算机（machines.ts 注册表键，如 "computer-44"）；缺省取注册表第一台。
   *  这里只校验字符串形状，注册表解析在 machineForLevel 中进行。 */
  machine?: string;
}
export interface LevelSpec {
  id: number;
  title: string;
  caption: string;
  goal: string;
  formula: string;
  /** 章节号（≥1）；上界在目录装载时按“基础 7 章 + 各关卡包追加”动态检查。 */
  chapter: number;
  inputs: [string, number][];
  outputs: [string, number][];
  /** 本关可用门型；缺省时第 1–20 关按解锁表推导，其余取全部门型。 */
  allowed?: GateType[];
  hints: string[];
  rewardName?: string;
  defaultProgram?: number[];
  /** 关卡钩子声明：值是 "包键/钩子名" 引用，在事件期由 levelPack 注册表解析（编译期只校验形状）。 */
  hooks?: LevelHooks;
  combinational?: CombinationalSpec;
  sequential?: SequentialSpec;
  program?: ProgramSpec;
}

/** 编程关用例注册表：spec 编译时登记，programmingCases 先查这里再回退到旧 switch。 */
export const programCaseRegistry = new Map<number, ProgramCase[]>();
/** 编程关参考汇编源注册表，programmingReferenceSource 优先查询。 */
export const programSourceRegistry = new Map<number, string>();

function fail(id: number, message: string): never {
  throw new Error(`关卡 ${id}：${message}`);
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const whole = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) ? value : undefined;
const RESERVED_PORTS = new Set(['div', 'mod']);
const PORT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parsePorts(id: number, value: unknown, kind: string, seen: Set<string>): Port[] {
  if (!Array.isArray(value) || value.length === 0) fail(id, `${kind}端口不能为空。`);
  return value.map(entry => {
    if (!Array.isArray(entry) || entry.length !== 2) fail(id, `${kind}端口必须是 [id, bits] 二元组。`);
    const name = text(entry[0]), bits = whole(entry[1]);
    if (!name || !PORT_NAME.test(name)) fail(id, `${kind}端口名“${String(entry[0])}”不合法。`);
    if (RESERVED_PORTS.has(name)) fail(id, `端口名“${name}”是表达式保留字。`);
    if (bits === undefined || bits < 1 || bits > 32) fail(id, `端口 ${name} 的位宽必须是 1–32。`);
    if (seen.has(name)) fail(id, `端口名“${name}”重复。`);
    seen.add(name);
    return { id: name, label: name, bits };
  });
}

/** 解析“整数值记录”：键须匹配 keyRange（端口名或字节地址），值须落在 [min, max]。 */
function parseIntRecord(id: number, value: unknown, label: string, keys: Set<string> | 'byte-address', min: number, max: number): Record<string, number> {
  if (!isRecord(value)) fail(id, `${label}必须是对象。`);
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    const numberValue = whole(raw);
    if (numberValue === undefined || numberValue < min || numberValue > max)
      fail(id, `${label}的“${key}”取值必须是 ${min}–${max} 的整数。`);
    if (keys === 'byte-address') {
      if (!/^\d+$/.test(key) || Number(key) > 255) fail(id, `${label}的地址“${key}”必须在 0–255。`);
    } else if (!keys.has(key)) fail(id, `${label}引用了未声明的端口“${key}”。`);
    result[key] = numberValue;
  }
  return result;
}

function validateCombinational(id: number, section: unknown, inputPorts: Port[], outputPorts: Port[]): CombinationalSpec {
  if (!isRecord(section)) fail(id, 'combinational 段必须是对象。');
  const spec = section as CombinationalSpec;
  const inputIds = new Set(inputPorts.map(p => p.id));
  const outputIds = new Set(outputPorts.map(p => p.id));
  const hasExpect = isRecord(spec.expect), hasTable = Array.isArray(spec.truthTable);
  if (hasExpect === hasTable) fail(id, 'combinational 段必须且只能提供 expect 表达式或 truthTable 之一。');
  if (hasExpect) {
    const expect = spec.expect as Record<string, string>;
    if (new Set(Object.keys(expect)).size !== outputIds.size || [...outputIds].some(o => !(o in expect)))
      fail(id, 'expect 必须恰好覆盖每个输出端口。');
    for (const [output, source] of Object.entries(expect)) {
      if (typeof source !== 'string') fail(id, `输出 ${output} 的表达式必须是字符串。`);
      try { compileExpression(source, inputIds); } catch (error) {
        fail(id, `输出 ${output} 的表达式无效：${(error as Error).message}`);
      }
    }
  } else {
    const limits = Object.fromEntries(inputPorts.map(p => [p.id, 2 ** p.bits - 1]));
    spec.truthTable!.forEach((row, index) => {
      if (!isRecord(row)) fail(id, `真值表第 ${index + 1} 行必须是对象。`);
      const inputs = parseIntRecord(id, row.inputs, `真值表第 ${index + 1} 行输入`, inputIds, 0, Infinity);
      for (const key of inputIds) if (!(key in inputs)) fail(id, `真值表第 ${index + 1} 行缺少输入端口“${key}”。`);
      const outputs = parseIntRecord(id, row.outputs, `真值表第 ${index + 1} 行输出`, new Set(outputIds), 0, Infinity);
      for (const key of outputIds) if (!(key in outputs)) fail(id, `真值表第 ${index + 1} 行缺少输出端口“${key}”。`);
      for (const [key, value] of Object.entries(inputs))
        if (value > limits[key]) fail(id, `真值表第 ${index + 1} 行输入“${key}”超出位宽。`);
      for (const [key, value] of Object.entries(outputs))
        if (value > 2 ** outputPorts.find(p => p.id === key)!.bits - 1) fail(id, `真值表第 ${index + 1} 行输出“${key}”超出位宽。`);
    });
  }
  if (spec.cases !== undefined) validateCaseSection(id, spec.cases, inputPorts);
  if (spec.machine !== undefined && (typeof spec.machine !== 'string' || !/^[^\s/]{1,64}$/.test(spec.machine)))
    fail(id, 'combinational.machine 必须是不含空白与斜杠、1–64 字符的注册表键。');
  return spec;
}

/** 校验公开用例集：手写数组立即校验；生成器引用只查名字，展开数据在编译期走同一校验。 */
function validateCaseSection(id: number, cases: CombinationalSpec['cases'], inputPorts: Port[]): void {
  if (!Array.isArray(cases)) {
    if (!isRecord(cases) || typeof (cases as { generator?: unknown }).generator !== 'string'
      || !(cases as { generator: string }).generator) fail(id, 'cases 必须是非空数组或 { "generator": "名字" }。');
    return;
  }
  validateCaseList(id, cases, inputPorts);
}

/** 校验用例列表内容（手写与生成器展开共用）。 */
function validateCaseList(id: number, cases: unknown, inputPorts: Port[]): asserts cases is Record<string, number>[] {
  if (!Array.isArray(cases) || cases.length === 0) fail(id, 'cases 必须是非空数组。');
  const inputIds = new Set(inputPorts.map(p => p.id));
  cases.forEach((sample, index) => {
    const inputs = parseIntRecord(id, sample, `cases 第 ${index + 1} 项`, inputIds, 0, Infinity);
    for (const key of inputIds) if (!(key in inputs)) fail(id, `cases 第 ${index + 1} 项缺少输入端口“${key}”。`);
    for (const [port, value] of Object.entries(inputs))
      if (value > 2 ** inputPorts.find(p => p.id === port)!.bits - 1) fail(id, `cases 第 ${index + 1} 项输入“${port}”超出位宽。`);
  });
}

function validateSequential(id: number, section: unknown, inputPorts: Port[], outputPorts: Port[]): SequentialSpec {
  if (!isRecord(section)) fail(id, 'sequential 段必须是对象。');
  const spec = section as unknown as SequentialSpec;
  const hasScenarios = spec.scenarios !== undefined, hasGenerator = spec.generator !== undefined;
  if (hasScenarios === hasGenerator) fail(id, 'sequential 段必须且只能提供 scenarios 或 generator 之一。');
  if (hasGenerator) {
    if (typeof spec.generator !== 'string' || !spec.generator) fail(id, 'generator 必须是非空字符串。');
  } else validateScenarioList(id, spec.scenarios!, inputPorts, outputPorts);
  if (spec.machine !== undefined && (typeof spec.machine !== 'string' || !/^[^\s/]{1,64}$/.test(spec.machine)))
    fail(id, 'sequential.machine 必须是不含空白与斜杠、1–64 字符的注册表键。');
  return spec;
}

/** 校验场景列表内容（手写与生成器展开共用）。 */
function validateScenarioList(id: number, scenarios: ScenarioSpec[], inputPorts: Port[], outputPorts: Port[]): void {
  if (!Array.isArray(scenarios) || scenarios.length === 0) fail(id, 'scenarios 不能为空。');
  const inputIds = new Set(inputPorts.map(p => p.id));
  const outputIds = new Set(outputPorts.map(p => p.id));
  scenarios.forEach((scenario, index) => {
    if (!isRecord(scenario)) fail(id, `scenarios 第 ${index + 1} 项必须是对象。`);
    if (typeof scenario.label !== 'string' || !scenario.label) fail(id, `scenarios 第 ${index + 1} 项缺少 label。`);
    if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) fail(id, `场景“${scenario.label}”的 steps 不能为空。`);
    if (scenario.program !== undefined) {
      if (!Array.isArray(scenario.program) || scenario.program.length > 256
        || scenario.program.some(word => whole(word) === undefined || word < 0 || word > 65535))
        fail(id, `场景“${scenario.label}”的 program 必须是最多 256 个 16 位指令字。`);
    }
    scenario.steps.forEach((step, stepIndex) => {
      if (!isRecord(step)) fail(id, `场景“${scenario.label}”第 ${stepIndex + 1} 步必须是对象。`);
      if (step.tick !== undefined && typeof step.tick !== 'boolean') fail(id, `场景“${scenario.label}”第 ${stepIndex + 1} 步的 tick 必须是布尔值。`);
      parseIntRecord(id, step.inputs, `场景“${scenario.label}”第 ${stepIndex + 1} 步输入`, inputIds, 0, Infinity);
      const expected = parseIntRecord(id, step.expected, `场景“${scenario.label}”第 ${stepIndex + 1} 步期望`, outputIds, 0, Infinity);
      for (const key of outputIds) if (!(key in expected)) fail(id, `场景“${scenario.label}”第 ${stepIndex + 1} 步缺少期望输出“${key}”。`);
      for (const [key, value] of Object.entries(expected))
        if (value > 2 ** outputPorts.find(p => p.id === key)!.bits - 1) fail(id, `场景“${scenario.label}”第 ${stepIndex + 1} 步期望“${key}”超出位宽。`);
    });
  });
}

function validateProgram(id: number, section: unknown): ProgramSpec {
  if (!isRecord(section)) fail(id, 'program 段必须是对象。');
  const spec = section as unknown as ProgramSpec;
  if (!Array.isArray(spec.cases) || spec.cases.length === 0) fail(id, 'program.cases 不能为空。');
  spec.cases.forEach((useCase, index) => {
    if (!isRecord(useCase)) fail(id, `program.cases 第 ${index + 1} 项必须是对象。`);
    if (typeof useCase.label !== 'string' || !useCase.label) fail(id, `program.cases 第 ${index + 1} 项缺少 label。`);
    parseIntRecord(id, useCase.memory, `用例“${useCase.label}”的 memory`, 'byte-address', 0, 255);
    if (!Array.isArray(useCase.expectedOutput) || useCase.expectedOutput.some(v => whole(v) === undefined || v < 0 || v > 255))
      fail(id, `用例“${useCase.label}”的 expectedOutput 必须是 0–255 的字节数组。`);
    const maxCycles = whole(useCase.maxCycles);
    if (maxCycles === undefined || maxCycles < 1 || maxCycles > 100000) fail(id, `用例“${useCase.label}”的 maxCycles 必须是 1–100000。`);
    if (useCase.expectedMemory !== undefined)
      parseIntRecord(id, useCase.expectedMemory, `用例“${useCase.label}”的 expectedMemory`, 'byte-address', 0, 255);
  });
  if (spec.referenceSource !== undefined && (typeof spec.referenceSource !== 'string' || spec.referenceSource.length > 32000))
    fail(id, 'referenceSource 必须是不超过 32000 字符的字符串。');
  if (spec.machine !== undefined && (typeof spec.machine !== 'string' || !/^[^\s/]{1,64}$/.test(spec.machine)))
    fail(id, 'program.machine 必须是不含空白与斜杠、1–64 字符的注册表键。');
  return spec;
}

function validateLevelSpec(input: unknown): LevelSpec {
  if (!isRecord(input)) throw new Error('关卡必须是 JSON 对象。');
  const id = whole(input.id);
  if (id === undefined || id < 1) fail(id ?? 0, 'id 必须是正整数。');
  for (const key of ['title', 'caption', 'goal', 'formula'] as const)
    if (typeof input[key] !== 'string' || !(input[key] as string)) fail(id, `${key} 不能为空。`);
  const chapter = whole(input.chapter);
  if (chapter === undefined || chapter < 1) fail(id, 'chapter 必须是正整数章节号（上界在目录装载时按合并章节数检查）。');
  if (!Array.isArray(input.hints) || input.hints.length !== 3 || input.hints.some(h => typeof h !== 'string' || !h))
    fail(id, 'hints 必须是恰好 3 条非空提示。');
  if (input.rewardName !== undefined && (typeof input.rewardName !== 'string' || !input.rewardName))
    fail(id, 'rewardName 必须是非空字符串。');
  const seen = new Set<string>();
  const inputPorts = parsePorts(id, input.inputs, '输入', seen);
  const outputPorts = parsePorts(id, input.outputs, '输出', seen);
  if (input.allowed !== undefined) {
    if (!Array.isArray(input.allowed) || input.allowed.length === 0 || input.allowed.some(g => !gateTypes.includes(g as GateType)))
      fail(id, 'allowed 必须是非空的已知门型数组。');
  }
  if (input.defaultProgram !== undefined) {
    if (!Array.isArray(input.defaultProgram) || input.defaultProgram.length > 256
      || input.defaultProgram.some(w => whole(w) === undefined || w < 0 || w > 65535))
      fail(id, 'defaultProgram 必须是最多 256 个 16 位指令字。');
  }
  if (input.hooks !== undefined) {
    if (!isRecord(input.hooks)) fail(id, 'hooks 必须是对象。');
    for (const [event, ref] of Object.entries(input.hooks)) {
      if (!(LEVEL_HOOK_KEYS as readonly string[]).includes(event))
        fail(id, `hooks 的键必须是 ${LEVEL_HOOK_KEYS.join(' / ')} 之一。`);
      if (typeof ref !== 'string' || !/^[^\s/]{1,64}\/[^\s/]{1,64}$/.test(ref))
        fail(id, `hooks.${event} 必须是形如“包键/钩子名”的引用（两段各 1–64 个字符，不能含空白与斜杠）。`);
    }
  }
  const sections = (['combinational', 'sequential', 'program'] as const).filter(key => input[key] !== undefined);
  if (sections.length !== 1) fail(id, `必须且只能提供 combinational / sequential / program 之一，当前有 ${sections.length} 个。`);
  if (input.combinational !== undefined) validateCombinational(id, input.combinational, inputPorts, outputPorts);
  if (input.sequential !== undefined) validateSequential(id, input.sequential, inputPorts, outputPorts);
  if (input.program !== undefined) validateProgram(id, input.program);
  return input as unknown as LevelSpec;
}

const normalize = (value: number, bits: number): number => ((value % 2 ** bits) + 2 ** bits) % 2 ** bits;

/** 把声明式关卡编译为内部 Level：表达式闭包 / 真值表查找 / 帧时间线 / 编程用例注册。
 *  context 供关卡包目录装载时传入包键、包内编号与包清单（生成器解析与上下文）；直接调用可省略。 */
export function compileLevelSpec(input: unknown, context?: CompileContext): Level {
  const spec = validateLevelSpec(input);
  const inputPorts = spec.inputs.map(([id, bits]) => ({ id, label: id, bits }));
  const outputPorts = spec.outputs.map(([id, bits]) => ({ id, label: id, bits }));
  const defaults = Object.fromEntries(inputPorts.map(p => [p.id, 0]));
  const mode = spec.sequential ? 'sequential' as const : spec.program ? 'program' as const : undefined;
  const allowed = spec.allowed
    ?? (spec.id <= 20 ? gateUnlocks.filter(([, first]) => spec.id >= first).map(([type]) => type) : [...gateTypes]);

  const inputIds = inputPorts.map(p => p.id);
  const compiledExpressions = spec.combinational?.expect
    ? Object.fromEntries(Object.entries(spec.combinational.expect).map(([output, source]) =>
        [output, compileExpression(source, inputIds)]))
    : undefined;

  // 生成器引用在此展开为具体帧/用例数据，并复用手写数据的同一套校验，两条路径编译结果完全一致。
  // 解析走 levelPack：裸名查基础 levelGenerators，"包键/名字" 查对应关卡包（老关卡引用零迁移）；
  // 目录装载传入包清单时按清单解析（compileCatalogue 的守卫与解析使用同一份包数据）。
  const lookupScenario = context?.packs ? (name: string) => findScenarioGenerator(name, context.packs!) : resolveScenarioGenerator;
  const lookupCase = context?.packs ? (name: string) => findCaseGenerator(name, context.packs!) : resolveCaseGenerator;
  const expandWith = <T>(lookup: (name: string) => ((context: GeneratorContext) => T[]) | undefined, name: string, validate: (data: T[]) => void): T[] => {
    const generator = lookup(name);
    if (!generator) fail(spec.id, `未知的生成器“${name}”。`);
    const data = generator({ id: spec.id, inputPorts, outputPorts,
      ...(context?.pack ? { pack: context.pack, localId: context.localId } : {}) });
    validate(data);
    return data;
  };
  const scenarios = spec.sequential === undefined ? undefined
    : spec.sequential.scenarios !== undefined ? spec.sequential.scenarios
    : expandWith(lookupScenario, spec.sequential.generator!,
      data => validateScenarioList(spec.id, data, inputPorts, outputPorts));
  const publicCases = spec.combinational?.cases === undefined ? undefined
    : Array.isArray(spec.combinational.cases) ? spec.combinational.cases
    : expandWith(lookupCase, spec.combinational.cases.generator, data => validateCaseList(spec.id, data, inputPorts));

  const expectedOutputs = (inputs: Inputs): Outputs => {
    if (spec.combinational?.truthTable) {
      const key = inputPorts.map(p => inputs[p.id]).join(',');
      const row = spec.combinational.truthTable.find(r => inputPorts.map(p => r.inputs[p.id]).join(',') === key);
      if (!row) throw new Error(`关卡 ${spec.id}：真值表缺少输入组合 (${key})。`);
      return { ...row.outputs };
    }
    if (compiledExpressions) {
      const outputs: Outputs = {};
      for (const [output, evaluate] of Object.entries(compiledExpressions)) {
        const bits = outputPorts.find(p => p.id === output)!.bits;
        outputs[output] = normalize(evaluate(inputs), bits);
      }
      return outputs;
    }
    // 时序/编程关的 expectedOutputs 仅供兼容展示：真正的判题走 sequences 场景与编程用例。
    if (scenarios) return { ...scenarios[0].steps[0].expected };
    return {};
  };

  const sequences = scenarios
    ? (): TestSequence[] => scenarios.map((scenario, index) => ({
        id: scenario.id ?? `level-${spec.id}-scenario-${index + 1}`,
        label: scenario.label,
        ...(scenario.program ? { program: [...scenario.program] } : {}),
        steps: scenario.steps.map(step => ({
          inputs: { ...defaults, ...step.inputs },
          tick: step.tick ?? true,
          expectedOutputs: { ...step.expected },
        })),
      }))
    : undefined;

  if (spec.program) {
    programCaseRegistry.set(spec.id, spec.program.cases.map((useCase, index): ProgramCase => ({
      id: useCase.id ?? `program-${spec.id}-${index + 1}`,
      label: useCase.label,
      memory: Object.fromEntries(Object.entries(useCase.memory).map(([address, value]) => [Number(address), value])),
      expectedOutput: [...useCase.expectedOutput],
      maxCycles: useCase.maxCycles,
      ...(useCase.expectedMemory
        ? { expectedMemory: Object.fromEntries(Object.entries(useCase.expectedMemory).map(([address, value]) => [Number(address), value])) }
        : {}),
    })));
    if (spec.program.referenceSource) programSourceRegistry.set(spec.id, spec.program.referenceSource);
  }

  return {
    id: spec.id, title: spec.title, caption: spec.caption, goal: spec.goal, formula: spec.formula,
    chapter: spec.chapter,
    inputs: inputPorts.map(p => p.id), inputPorts, outputPorts, allowed,
    hints: [...spec.hints], rewardName: spec.rewardName,
    ...(spec.defaultProgram ? { defaultProgram: [...spec.defaultProgram] } : {}),
    ...((spec.program?.machine ?? spec.sequential?.machine ?? spec.combinational?.machine) ? { machine: spec.program?.machine ?? spec.sequential?.machine ?? spec.combinational?.machine } : {}),
    ...(scenarios?.some(scenario => scenario.program !== undefined) ? { programRom: true } : {}),
    ...(spec.hooks && Object.keys(spec.hooks).length ? { hooks: { ...spec.hooks } } : {}),
    expectedOutputs,
    ...(mode ? { mode } : {}),
    ...(scenarios ? { sequences } : {}),
    ...(publicCases ? { cases: () => publicCases.map(sample => ({ ...sample })) } : {}),
  };
}

/** TS 入口：类型化 spec 走同一编译器（含全部运行时校验），供复杂时序机关卡在 TS 中编写。 */
export function defineLevel(spec: LevelSpec): Level {
  return compileLevelSpec(spec);
}
