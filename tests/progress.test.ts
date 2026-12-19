// 进度助手测试：连续的基础目录（1..56）上与旧的"id 当序号"语义完全等价；
// 关卡包引入的跳号 id（useful-computer 的 921）按目录位置编号/解锁/前进。
import { describe, expect, it } from 'vitest';
import { levels } from '../src/levels';
import { displayNumber, frontierLevelId, isCleared, isUnlocked, levelPosition, makeProgress, nextLevelId, unlockedCount } from '../src/progress';

describe('progress helpers on the real catalogue', () => {
  const base = levels.filter(level => level.pack === undefined);

  it('is equivalent to id-based semantics across the contiguous base catalogue', () => {
    expect(base).toHaveLength(56);
    expect(base.map(level => displayNumber(level.id))).toEqual(base.map(level => level.id));
    for (let done = 0; done <= base.length; done += 7) {
      for (const level of base) {
        expect(isUnlocked(level.id, done)).toBe(level.id <= done + 1);
        expect(isCleared(level.id, done)).toBe(level.id <= done);
      }
      // 前沿仍在基础目录内时（done < 56），与旧的 min(done+1, 关数) 语义一致。
      if (done < base.length) expect(frontierLevelId(done)).toBe(Math.min(done + 1, base.length));
    }
    expect(levelPosition(0)).toBe(-1);
    expect(levelPosition(999)).toBe(-1);
    expect(nextLevelId(55)).toBe(56);
    expect(unlockedCount(0)).toBe(1);
  });

  it('numbers the shipped pack levels by position, gated behind the whole base catalogue', () => {
    expect(displayNumber(921)).toBe(57);
    expect(displayNumber(931)).toBe(67);
    expect(levelPosition(921)).toBe(56);
    expect(isUnlocked(921, 55)).toBe(false); // 第 56 关尚未通过
    expect(isUnlocked(921, 56)).toBe(true);
    expect(frontierLevelId(55)).toBe(56);
    expect(frontierLevelId(56)).toBe(921); // 全通关后前沿落到包关卡
    expect(nextLevelId(56)).toBe(921);
    for (const id of [921, 922, 926, 930]) expect(nextLevelId(id)).toBe(id + 1); // 包关卡按目录顺序前进
    expect(nextLevelId(931)).toBeUndefined(); // 包关卡即目录末尾
    expect(unlockedCount(56)).toBe(57);
    expect(unlockedCount(66)).toBe(67);
  });
});

describe('progress helpers on a sparse pack catalogue', () => {
  const sparse = makeProgress([{ id: 1 }, { id: 2 }, { id: 101 }, { id: 205 }]);

  it('numbers and navigates by position, not id value', () => {
    expect([1, 2, 101, 205].map(id => sparse.displayNumber(id))).toEqual([1, 2, 3, 4]);
    expect(sparse.nextLevelId(2)).toBe(101);
    expect(sparse.nextLevelId(205)).toBeUndefined();
    expect(sparse.frontierLevelId(2)).toBe(101);
    expect(sparse.frontierLevelId(99)).toBe(205); // 全通关后停在最后一关
  });

  it('unlocks and clears by position regardless of gaps', () => {
    expect(sparse.isUnlocked(101, 2)).toBe(true);  // 前沿 = 第 3 关
    expect(sparse.isUnlocked(205, 2)).toBe(false); // 第 4 关尚未解锁
    expect(sparse.isUnlocked(101, 1)).toBe(false);
    expect(sparse.isCleared(101, 3)).toBe(true);
    expect(sparse.isCleared(101, 2)).toBe(false);
    expect(sparse.isUnlocked(57, 3)).toBe(false);  // 不在目录
    expect(sparse.isCleared(57, 4)).toBe(false);
  });
});
