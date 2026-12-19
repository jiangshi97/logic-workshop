// 包关卡参考电路守卫：所有关卡的 fixtures 参考电路必须通过结构校验（含 model.ts 的
// 200 节点/400 线存档规模上限——超限会让 e2e 的存档导入直接被拒），包内组合关的参考电路
// 还要在全部公开用例上与关卡期望值一致（判题与参考实现是两套独立实现，互为对拍）；
// 924/925 用判题入口逐场景回放，926–931 的参考程序则在 minirv 机器上走完整判题。
import { describe, expect, it } from 'vitest';
import { getLevel, levels, testInputs } from '../src/levels';
import { validateCircuit } from '../src/model';
import { compileCombinational } from '../src/combinationalEvaluator';
import { judge } from '../src/simulator';
import { referenceCircuit } from './fixtures';
import { canonicalMachineLibrary, programmingReferenceCircuit } from '../src/machines';

describe('pack reference circuits', () => {
  it('keeps every fixture circuit valid and within the save size limits', () => {
    // 编程关的固定机器与包组件都属于代码拥有的规范面：用 canonicalMachineLibrary（教学组件 + 各机闭包）校验。
    const library = canonicalMachineLibrary();
    for (const level of levels)
      expect(validateCircuit(referenceCircuit(level.id), library), `关卡 ${level.id}`).toEqual([]);
  });

  it('solves the six-operation ALU pack level against its full public case set', () => {
    const run = compileCombinational(referenceCircuit(921));
    expect(run).toBeTypeOf('function');
    const cases = testInputs(921);
    expect(cases.length).toBeGreaterThan(13000); // 全 A × 边界 B × Op 0..5 + 非法 Op 抽检
    for (const inputs of cases) expect(run!(inputs)).toEqual(getLevel(921).expectedOutputs(inputs));
  });

  it('solves the minirv controller against its full public case set', () => {
    const run = compileCombinational(referenceCircuit(923), canonicalMachineLibrary());
    expect(run).toBeTypeOf('function');
    const cases = testInputs(923);
    expect(cases.length).toBeGreaterThan(1000); // 17 条指令代表字 × Z × Borrow × Phase + §4 逐条非法探针
    for (const inputs of cases) expect(run!(inputs)).toEqual(getLevel(923).expectedOutputs(inputs));
  });

  it('replays every 922 regfile, 924 datapath and 925 whole-machine scenario on the real circuits', () => {
    const library = canonicalMachineLibrary();
    for (const id of [922, 924, 925]) {
      const result = judge(referenceCircuit(id), library);
      expect(result.error, `关卡 ${id}`).toBeUndefined();
      expect(result.passed, `关卡 ${id}`).toBe(true);
    }
  });

  it('judges the 926–931 reference programs on the minirv machine', () => {
    const library = canonicalMachineLibrary();
    for (let id = 926; id <= 931; id++) {
      const result = judge(programmingReferenceCircuit(id), library);
      expect(result.error, `关卡 ${id}`).toBeUndefined();
      expect(result.passed, `关卡 ${id}`).toBe(true);
    }
  });
});
