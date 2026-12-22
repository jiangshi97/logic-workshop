# minirv 指令集设计（逻辑工坊第二套 ISA）

> 状态：指令集本体已定稿并钉进测试（`content/packs/useful-computer/isa-minirv.ts` + `tests/isa-minirv.test.ts`）；
> 机器电路（`machine.ts`，注册键 `minirv-927`）与第八章关卡弧线（921–933，全章 13 关）也已落地（见 §8 完成记录）。

## 1. 设计来源与原则

参考**一生一芯（ysyx）minirv** 教学子集的设计原则——x0 恒零、load/store 架构、寄存器-寄存器
运算、ADDI 万能立即数、JALR 调用返回——按游戏引擎的硬约束压缩实现：

| 硬约束 | 取值 | 对设计的影响 |
|---|---|---|
| ROM 原语 | 256 × 16 位 | 指令字 16 位、程序空间 256 字 |
| RAM 原语 | 256 × 8 位 | 数据 8 位、地址 0–255（mod 256） |
| 判题基建 | OUT 事件 + Halt/Fault 端口 + RAM 键 `memory` | 三相位判题沿用，`isOutputInstruction` 判 OUT |
| 关卡上限 | 整机 ≤2000 展开门（v1 为 882） | 多寄存器数据通路必须精简（见 §5） |

十六位装不下 RV32E（8 寄存器 + 有符号 12 位立即数 + funct7），布局在
「8 寄存器 + 7 位立即数」与「4 寄存器 + 8 位全宽立即数」之间二选一，**已定稿后者**：

- 立即数一步直达任意地址（`LB x1, 240(x0)`）与一步装载任意常数（`ADDI rd, x0, imm`）；
- 代价是只有 3 个暂存寄存器 x1–x3、分支偏移只有 ±32——对教学机的短循环足够。

## 2. 编码格式

指令字 16 位，字段位置跨格式统一（RISC-V 式固定槽位）：

```
15  13 12  11 10  9  8   6  5   0
┌──────┬──────┬──────┬──────┬──────┐
│opcode│  F1  │  F2  │funct3│ 低位 │
└──────┴──────┴──────┴──────┴──────┘
```

F1/F2 的含义随格式变化（寄存器编号 rd/rs1/rs2，或并入跳转偏移）；`funct3` 与保留位
共同承载操作码内的选择与合法性。

### 指令总表（17 条助记符，八个主操作码全部有主）

| opcode | 助记符 | funct3/保留位约定 | 汇编语法 | 语义（全部 mod 256，无标志位） |
|---|---|---|---|---|
| 000 | ADD | 000，[5]=0，[3:2]=rs2，[4]/[1:0] 保留 0 | `ADD rd, rs1, rs2` | rd ← rs1 + rs2 |
| 000 | SUB | 000，[5]=1 | `SUB rd, rs1, rs2` | rd ← rs1 − rs2 |
| 000 | XOR | 100 | `XOR rd, rs1, rs2` | rd ← rs1 ⊕ rs2 |
| 000 | NOT | 101，rs2 必须 00 | `NOT rd, rs1` | rd ← ~rs1 |
| 000 | OR | 110 | `OR rd, rs1, rs2` | rd ← rs1 ∨ rs2 |
| 000 | AND | 111 | `AND rd, rs1, rs2` | rd ← rs1 ∧ rs2 |
| 001 | ADDI | [8] 保留 0，imm8=[7:0] | `ADDI rd, rs1, imm` | rd ← rs1 + imm；NOP = `ADDI x0, x0, 0` |
| 010 | LB | 同上 | `LB rd, imm(rs1)` | rd ← RAM[(rs1+imm) mod 256] |
| 011 | SB | 同上，F1=rs2 | `SB rs2, imm(rs1)` | RAM[(rs1+imm) mod 256] ← rs2 |
| 100 | BEQ | 000，off6=[5:0] 有符号 | `BEQ rs1, rs2, 目标` | rs1 = rs2 则 PC ← 本条地址 + off6 |
| 100 | BNE | 001 | `BNE rs1, rs2, 目标` | rs1 ≠ rs2 则跳 |
| 100 | BLTU | 110 | `BLTU rs1, rs2, 目标` | rs1 < rs2（无符号）则跳 |
| 100 | BGEU | 111 | `BGEU rs1, rs2, 目标` | rs1 ≥ rs2（无符号）则跳 |
| 101 | JALR | [8] 保留 0，imm8 | `JALR rd, imm(rs1)` | rd ← PC+1；PC ← rs1 + imm |
| 110 | JAL | off8=[10:3] 有符号，[2:0] 保留 0 | `JAL rd, 目标` | rd ← PC+1；PC ← PC + off8 |
| 111 | OUT | 000，源在 F2=rs1，其余位 0 | `OUT rs` | Out ← rs（判题记为输出事件） |
| 111 | HLT | 001，其余位 0 | `HLT` | 停机 |

分支/跳转的目标一律是**相对偏移**：标签解析为「标签地址 − 本条地址」，数字字面量本身
就是相对偏移（可带负号）。立即数（ADDI/LB/SB/JALR 的 imm）一律无符号 0–255，符号只
存在于跳转偏移——与游戏 mod-256 的心智一致。

### x0 恒零

读 x0 恒得 0；写 x0 丢弃（机器写使能按 rd≠0 门控）。因此：
`li x2, 15` = `ADDI x2, x0, 15`；`JAL x0, off` = 无条件跳转；返回 = `JALR x0, 0(链接寄存器)`
（§6 的例子里链接寄存器是 x1）。

### 黄金编码示例（测试钉死）

```
ADDI x2, x0, 15   → 001_10_00_0_00001111 = 0x300F   （li 惯用）
LB   x1, 240(x0)  → 010_01_00_0_11110000 = 0x48F0   （一步直达任意地址）
BEQ  x1, x2, -3   → 100_10_01_000_111101 = 0x923D   （−3 = 111101）
JAL  x1, 100      → 110_01_01100100_000 = 0xCB20   （偏移 100 = 01100100 << 3）
OUT  x2           → 111_00_10_0_00000000 = 0xE400
HLT               → 111_00_00_1_00000000 = 0xE040
```

## 3. 与 minirv / RV32I 的对照

| minirv（ysyx 8 条） | 本指令集 | 说明 |
|---|---|---|
| add | ADD | 直译；RV 的 funct7 压缩为 [5]（加/减选择） |
| addi | ADDI | 直译；imm8 全宽 ⇒ **lui 不需要**（RV 里 lui+addi 两步装大常数，这里一步到位） |
| lw / lbu | LB | 字节机没有「字」的概念，字/字节变体合并 |
| sw / sb | SB | 同上 |
| jalr | JALR | 直译；返回 = `JALR x0, 0(x1)` |
| lui | — | 见上，被全宽 imm8 取代 |
| — | XOR/OR/AND/NOT | 游戏新增：承接第 921 关六运算 ALU；funct3 取 RV32I 真值（NOT 借用 RV 的 SRL 槽位 101） |
| — | BEQ/BNE/BLTU/BGEU | 游戏新增：funct3 取 RV32I 真值 000/001/110/111；无标志位——比较在分支指令内组合完成 |
| — | JAL | 压缩自 RV 的 jal；单寄存器字段 + 8 位偏移满程 ±128 |
| — | OUT/HLT | v1 遗产：判题的输出事件与停机约定 |

其余差异：指令字 16 位（RV32 为 32 位）；4 寄存器（RV32E 也才 16 个）；立即数无符号
（RV 为有符号，故 RV 需要 `addi rd, rs, -1` 的补码书写，这里用 `+255 ≡ −1 (mod 256)`）。

## 4. 非法编码全集

**没有未知操作码**——八个主操作码全部有主，非法性全部由 funct3 与保留位承载
（保留位探针正是 v1 的教学传统，第 923 指令格式、924 合法指令集与 925 控制器关的题型可以无缝延续）：

| opcode | 非法条件 |
|---|---|
| 000 | funct3 ∈ {001,010,011}；或 funct3 ≠ 000 时 [5] ≠ 0；或 NOT 的 rs2 ≠ 00；或 [4] ≠ 0；或 [1:0] ≠ 0 |
| 001/010/011/101 | [8] ≠ 0 |
| 100 | funct3 ∈ {010,011,100,101} |
| 110 | [2:0] ≠ 0 |
| 111 | funct3 ∉ {000,001}；或 OUT 的 F1 ≠ 0 或 [5:0] ≠ 0；或 HLT 的 F1 ≠ 0 或 F2 ≠ 0 或 [5:0] ≠ 0 |

全 65536 字扫描（测试对照独立实现的合法性判定）：合法字共 **21845 个（= 65535/3）**，
分布：ADD/SUB/XOR/OR/AND 各 64、NOT 16、ADDI/LB/SB/JALR 各 4096、四条分支各 1024、
JAL 1024、OUT 4、HLT 1。零填充 ROM（0x0000 = `ADD x0, x0, x0`）合法——复位后
不取指就无副作用，与 v1 的 NOP 填充一致。非法编码译为停机+故障（Halt=1、Fault=1）
且无副作用，沿用 v1 约定。

## 5. 多寄存器互动的电路成本

- 每条指令至多 **2 读 + 1 写**，2R1W 寄存器堆即够（RV32E 同款）：3 片 8 位寄存器 +
  两个 4:1 读口选择树 + rd 译码的写使能门控，估计 **+100~150 展开门**（v1 整机 882 门，
  上限 2000，余量充足）。
- **x0 不占存储**：读口下标 0 直接接常量 0，写使能对 rd=0 断路——比 v1 少一个实体
  寄存器，还省了「立即数只能进 A」的那一排特殊门。
- **无标志位**：删掉 v1 的 Z 寄存器与标志写使能；分支比较在指令内组合完成
  （BEQ/BNE = rs1−rs2 的零判定，BLTU/BGEU = rs1−rs2 的借位及其反相）。
- 承接第 921 关 ALU 的 funct3+[5] → Op 映射（控制器下一阶段照表接线）：

| 指令 | funct3 | [5] | ALU6 Op |
|---|---|---|---|
| ADD | 000 | 0 | 0（加） |
| SUB | 000 | 1 | 1（减） |
| AND | 111 | — | 2（按位与） |
| XOR | 100 | — | 3（按位异或） |
| OR | 110 | — | 4（按位或） |
| NOT | 101 | — | 5（取反） |
| ADDI / LB / SB / JALR 地址加法 | — | — | 0（加） |
| BEQ/BNE（零判定）、BLTU/BGEU（借位判定） | — | — | 1（减） |

**教学铁证**（累加器机 vs 寄存器机，本章主旨）：第 50 关两数相加，v1 参考解 16 条指令
（B 只能 MOVI 立即数、LOAD 只写 A，被迫自减循环计数）；minirv 上 4 条：

```asm
LB  x1, 240(x0)   ; 取第一个数
LB  x2, 241(x0)   ; 取第二个数
ADD x1, x1, x2
OUT x1
```

## 6. 示例程序

### 自减循环（±32 分支 + mod-256 心智）

```asm
        ADDI x1, x0, 5
loop:   ADDI x1, x1, 255   ; +255 ≡ −1 (mod 256)
        OUT  x1
        BNE  x1, x0, loop  ; 减到 0 为止
        HLT
```

### 子程序调用与返回（JAL/JALR）

```asm
        JAL  x1, double    ; 调用：返回地址存 x1
        OUT  x2            ; 回来后输出结果
        HLT
double: ADDI x2, x0, 7
        ADD  x2, x2, x2    ; 函数体：x2 ← x2 × 2
        JALR x0, 0(x1)     ; 返回：PC ← x1（链接值丢弃）
```

### XOR 交换（不占暂存寄存器）

```asm
XOR x1, x1, x2
XOR x2, x1, x2
XOR x1, x1, x2   ; 至此 x1、x2 互换
```

## 7. 实现与验证

- `src/isa.ts`：`OperandForm` 扩展 9 个多寄存器形态；`createFieldIsa` 对不认识的形态
  显式 throw（v1 行为零变化——v1 的 10 条指令与四种形态完全不受影响）。
- `content/packs/useful-computer/isa-minirv.ts`：手写 `minirvIsa: Isa`（布局装不进
  字段引擎的三段式，isa.ts 模块注释明确许可手写实现）。encode/decode 的 param/imm
  打包约定：双寄存器格式 param = (F1<<2)|F2、imm 见文件头（rrr 存 rs2、branch 存
  off6、jump 存 off8……）；行表的 `opcode` 字段是行索引（ADD/SUB 共享主操作码 000，
  靠 funct3+[5] 区分）。另导出 `minirvInstructions` 助记符清单供未来 MachineDescriptor。
- `tests/isa-minirv.test.ts`（51 用例）：黄金字逐条钉死；**全 65536 字扫描**对照测试侧
  独立合法性判定（合法字 ⇄ encode/decode 逐字往返 + 各指令合法字数）；标签前后向
  相对偏移；17 条助记符的反汇编再汇编逐字还原；错误报文带行号；`isOutputInstruction`；
  InstructionFilter 双闸门（v1 机拒收 minirv 助记符、minirv 拒收 MOVI 等）。
- 全量 `npx vitest run` 36 文件 395 用例全绿（v1 全部既有套件零变化）。

## 8. 阶段二完成记录（机器电路 + 第八章关卡弧线）

阶段二已落地，§6 三例与 §4 非法全集全部有门级电路与关卡承载：

1. **机器电路（`content/packs/useful-computer/machine.ts`）**：五个包组件
   （`alu6`/`regfile`/`predecodem`/`controllerm`/`datapathm`）+ 整机 `wholeMachine`，
   用 `architectureCore.ts`（零依赖内核，自 stash 拆出）的 Builder DSL 构建。
   - regfile：2R1W + x0 恒零（写口按 WAddr 译码断路、读口 4:1 树 0 号接零）；
   - predecodem：§4 非法全集的 Valid + imm8 与八主操作码独热；
   - controllerm：无标志位——Z/Borrow 由数据通路从 ALU 组合馈入（分支内比较），
     ALUOp 按 §5 映射表（bit0=SUB/XOR/NOT/分支、bit1=AND/XOR、bit2=OR/NOT）；
   - datapathm：比 v1 多 PC 入口（相对跳转目标加法器 + PC+1 链接值），rs2 读址随
     格式切换（OP 在 [3:2]、分支/SB 在 F1），JALR 目标复用 ALU 的 rs1+imm8；
   - 整机：三阶段拓扑镜像第 44 关，机器端口 E/R → PC/IR/Phase/x1/x2/x3/Out/Halt/Fault/Memory；
   - `minirv-927` 经 `pack.machines` 注册（isa 挂 `minirvIsa`，通关 927 解锁），
     判题 OUT 事件改走 `isOutputInstruction` 接口（v1 硬编码 `IR===0x8000` 的缺口补上）。
   - 门级对拍：`tests/minirv-machine.test.ts`（26 用例）——17 助记符微程序、分支 ±32/跳转
     ±128 偏移边界、JALR 目标与链接值、x0 写丢弃、§4 十五种非法探针（停机+故障无副作用）、
     §6 三例与 OUT 事件接口。
2. **第八章关卡（`levels/001`–`013` → 全局 921–933，全章 13 关）**：921 六运算 ALU（组合）→
   922 寄存器堆（时序）→ 923 指令格式（组合，F1/F2/Funct3/Imm8 切位段 + 八主操作码独热
   MAJ0–MAJ7，65536 字全穷举）→ 924 合法指令集（组合，只判 §4 的 Valid，65536 字全穷举）→
   925 控制器（组合，expect 公式按 §4+§5 直书；目标/提示文案改写为「调度中心」叙事并经
   `combinational.machine` 绑定 minirv 机开放「查看指令规范」对照）→ 926 数据通路（时序）→
   927 整机（defaultProgram = 自减循环）→ 928–933 六个编程关（两数相加/倒计时/三路比较/位掩码/
   子程序调用/XOR 交换，覆盖全部 17 条助记符，参考源在 minirv 机上端到端判题通过）。
   判题期望全部来自 `generators.ts` 的纯 TS oracle（`executeMinirv`/`computermOracle`），
   与门级电路互为对拍（`tests/pack-reference.test.ts`）。泛化基建（sequential.machine、
   programRom 数据驱动、38/44 去硬编码、ISA 感知面板与 runner）已随本轮全部复活。
3. ArchitecturePanel 信号名数组扩展（x1–x3 展示）、README/code-guide/level-authoring
   （+html）/level-api README 已同步。指令规范弹窗为手写 ISA 增加编码列（`IsaInstruction.encoding`：
   minirv 17 行标注主操作码·funct3 与保留位约束，即 §4 合法集的玩家侧对照表）；minirv 编程关的
   汇编帮助示例与占位符按 ISA 区分（不再显示 v1 的 A/Z 口径）。
4. **第八章铺垫插关与重编号（后续修订）**：控制器关从 922 寄存器堆一步跳到指令译码，缺 v1
   第 37 关的「指令格式」台阶——按 v1 弧线拆两关补齐：923「minirv 指令格式」（组合，
   [15:13] 八主操作码独热 + F1/F2/Funct3/Imm8 切位段，Funct3 按数值走 4 位总线，65536 字全穷举）
   与 924「合法指令集」（组合，只判 §4 的 Valid，谓词从控制器 Invalid 公式原样提取，65536 字
   全穷举；`predecodem` 组件 sourceLevel 改挂本关，控制器关起可直接放置成品）。原 923–931
   九关顺延 +2 为 925–933（`git mv` 保历史），机器键随整机关号改为 `minirv-927`（键不入存档，
   对旧档零影响），章末关 931 → 933（展示 67 → 69）。`tests/pack-reference.test.ts` 新增两
   新关参考电路（923 门级切片 / 924 predecodem 直连）对全部 65536 字与手写 expect 公式的互锁
   对拍；内容快照重生成并逐字节核对平移一致（编程关摘要因用例 id 内嵌关卡号而更新属预期）；
   docs/full-clear-demo.json 平移重生成（923/924 补参考证明、钩子顺延 928/933，69 关证明重验
   通过）；README/code-guide/level-authoring（+html）/level-api README 与本文档同步。老档
   导入按 v7 宽容解析自动降级：923–931 九条旧证明因关卡换代逐条丢弃、解锁链在 923 截断，
   两新关加九个顺延关重玩，其余进度原样保留。
