// useful-computer 关卡包：第 8 章「指令集扩展」。921 造出六运算 ALU，922–927 把 minirv 的
// 寄存器堆/指令格式/合法指令集/控制器/数据通路/整机逐级搭起来（通关 927 解锁 minirv 机器
// minirv-927），928–933 在整机上用全部 17 条指令编程。公共 API（事件目录、HookContext、
// 工具）统一从 'logic-level-api' 导入（packages/level-api，见其 README）；完整规则见
// docs/level-authoring.md 的“关卡包”一节。
// 规则提醒：顶层只组装描述符、不调用 src 的运行时函数（机器模块的回调除外，见 machine.ts 头注）；
// 对 src/machines.ts 只做 type import（防运行时循环依赖）。
import { range, type CaseGenerator, type HookContext, type LevelHook, type LevelPack } from 'logic-level-api';
import { PACK_ID_BASE, minirvMachine } from './machine';
import { regfileScenarios, controllermCases, datapathmScenarios, computermScenarios } from './generators';

/** 921 首次进入：点出本章主旨。 */
const firstIntoUc = ({ level, showMessage, store }: HookContext) => {
  const visits = (store.get<number>('clearCount') ?? 0) + 1;
  store.set('clearCount', visits);
  showMessage('新关卡', `「${level.title}」对于一个通用计算机，一套 ISA 是不够的：我们希望能扩展 ISA，以实现更强的计算功能。`);
};

/** 928 首次进入：927 通关后新机器已登记进注册表，介绍它在编程关的用法。 */
const newMachineReady = ({ level, showMessage }: HookContext) => {
  showMessage('新计算机', `「${level.title}」你在「minirv 计算机」造出的整机已登记为「minirv 计算机」：四个寄存器 x0–x3（x0 恒零），17 条指令覆盖运算、访存、分支与子程序调用。本章的编程关都在它上面运行——在指令规范里可以查到全部 17 条指令。`);
};

/** 933 首次通关：整章收官。 */
const chapterDone = ({ level, showMessage, store }: HookContext) => {
  const visits = (store.get<number>('clearCount') ?? 0) + 1;
  store.set('clearCount', visits);
  showMessage('第 8 章完成', `「${level.title}」通关！指令集扩展一章到此完成：从六运算 ALU 到 minirv 整机，运算、访存、分支与子程序调用的指令都亲手用过一遍了。`);
};

const alu6CaseList: CaseGenerator = ({ localId }) => {
  if (localId !== 1) return [];           // 按包内编号分派：001（921）用本生成器
  const cases = [];
  for (const A of range(256)) {
    const partners = new Set([0, 1, 127, 128, 254, 255, A, 255 - A, (A * 73) & 255]);
    for (const B of partners) for (const op of range(6)) cases.push({ A, B, Op: op });   // Op 0..5
  }
  for (const [A, B, Op] of [[0, 0, 6], [255, 1, 15], [128, 128, 9]] as const)
    cases.push({ A, B, Op });             // 非法 Op 走 expect 的 `: 0` 分支
  return cases;
};

const hooks = new Map<string, LevelHook>([
  ['first-into-uc', firstIntoUc],
  ['new-machine', newMachineReady],
  ['chapter-done', chapterDone],
]);

export const pack: LevelPack = {
  key: 'useful-computer',   // 必须与文件夹同名；JSON 引用它做命名空间（useful-computer/regfile）。
  idBase: PACK_ID_BASE,     // 本包关卡的全局 id = 920 + JSON id（首关 001 → 全局 921）。
  scenarioGenerators: new Map([['regfile', regfileScenarios], ['datapathm', datapathmScenarios], ['computerm', computermScenarios]]),
  caseGenerators: new Map([['alu6-cases', alu6CaseList], ['controllerm-cases', controllermCases]]),
  machines: [minirvMachine],
  chapters: ['指令集扩展'],
  hooks,
};
