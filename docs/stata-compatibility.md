# Stata 兼容性报告

本报告针对第一轮人工验收报告 001–084。以 GitHub 原有的 `bb16779` 为审计基线。输入使用用户提供的完整 **10 行 × 30 字段**印尼国际收支工作簿。导入、统计计算、会话状态和脚本生成均在浏览器本地运行。可用范围以以下矩阵为准。[验收数据与参考计算](../tests/stata/fixtures) · [项目测试说明](../tests/stata/README.md)

## 源码审计范围

Worker 读取表格和管理导入快照。命令词法、样本限定与表达式分别在解析模块实现，会话引擎管理操作提交、保留快照、当前与命名模型、标量和宏。矩阵分解、分布、模型与诊断在独立模块执行。导出读取初始快照和成功命令历史。已有资料库、表格清洗及保存流程继续由原模块处理。[Worker](../src/analysis/analysis.worker.ts) · [解析器](../src/analysis/syntax.ts) · [会话](../src/analysis/engine.ts) · [矩阵](../src/analysis/linearAlgebra.ts) · [复现](../src/analysis/replay.ts)

## 审计与修复

| 编号 | 分类 | 核实及修改 | 回归验证 |
| --- | --- | --- | --- |
| 012、078–079 | 显示及缺失样本语义 | `pwcorr, sig` 的对角线留空。相关系数与样本量矩阵分别保持成对删除或完整案例规则。 | 实际工作簿、独立 SciPy。 |
| 017–018 | 后估计状态 | 原先按数据对象身份拒绝第二次预测。现比较所需变量和值、行顺序与时间设定，添加预测变量及其他无关变量后可继续预测。 | `xb → residuals → stdp`，模型变量修改后拒绝预测。 |
| 020 | 参考定义差异 | `estat hettest` 默认正态性假设得到 χ² 0.0203656319、p 0.8865206361。报告中的另一组 χ² 0.0313338069、p 0.8594977242 对应 `iid` 的 N·R²。保留默认算法，并实现 `iid`、`fstat` 和 `rhs`／显式变量语法的子集。 | 官方公式及独立辅助回归。默认、iid、F 三种定义均自动通过。 |
| 026–028 | 原生语法 | `b` 合法且系数始终显示。支持 `b()`、`se()`、`t()`、`p()`、`stfmt()` 的格式子集以及同时显示标准误和 p 值。 | 官方语法、实测模型表和显示值。 |
| 051 | 共线性语义 | 对标准化的设计矩阵检测数值秩，保留截距并按命令顺序保留可估计项。列出省略项，使用实际可估计秩计算回归自由度及方差。传统 FE 和吸收回归也省略组内共线项。RE 使用组内实际秩计算 σₑ，自身可估计的时间不变项继续保留。 | 实际工作簿的 `goods2 = 2*v3`、人工构造重复列、官方 FE 示例中的时间不变变量。 |
| 055–058 | 模型摘要及适用边界 | 二元模型显示 Log likelihood，保存完整模型与仅截距模型的似然。正负类完全分离时不返回有限的伪估计。 | 独立 SciPy 优化器核对有有限极大值的模型。线性规划确认工作簿上 `positive v3 v6` 完全分离。 |
| 063 | 数值尾概率 | 双侧正态 p 值直接用 χ² 上尾计算。有限统计量的真实浮点下溢用 `< 5e-324` 表示。RE 的模型主体未替换。 | SciPy 核对到约 1.15×10⁻²⁹⁹，另对照官方不平衡面板回归。FE 的 corr(uᵢ,Xb) 改用逐观测相关，并匹配官方输出。 |
| 038、041、043、060、064–065 | 原缺失命令、选项 | 实现 Newey–West、`tabulate, col`、2×2 Fisher、2SLS robust/cluster、FE 聚类、吸收组嵌套的 areg 聚类。 | 独立 NumPy／SciPy 及官方 FE 聚类示例。 |
| 068–076、080–085 | 数据、后估计与元数据 | 加入累计 `sum()`、组内 `_N` 回归测试、`collapse`、`xtsum`、`xttest0`、部分 Hausman、`preserve/restore`、`duplicates`、`label`、`format`、`order` 和 `assert`。085 在人工报告中未执行，本轮首次自动验证。 | 完整工作簿与构造的非平衡面板、失败命令及状态回滚测试。 |

原生定义来自 [回归后估计](https://www.stata.com/manuals/rregresspostestimation.pdf) · [估计结果表](https://www.stata.com/manuals/restimatestable.pdf) · [面板模型](https://www.stata.com/manuals/xtxtreg.pdf) · [面板后估计](https://www.stata.com/manuals/xtxtregpostestimation.pdf) · [工具变量](https://www.stata.com/manuals/rivregress.pdf) · [Newey–West](https://www.stata.com/manuals/tsnewey.pdf)

## 实际兼容性矩阵

「已实现」用于完成所列子功能的条目。「部分实现」表示仅支持列出的语法、样本或模型。「未实现」表示无对应执行器。「已知存在缺陷」用于能核实与 Stata 行为仍不一致的路径，不能因当前结果通过而忽略。「验证通过」仅指相应测试覆盖的路径。单独标为「尚未充分验证」的行为不能据此视作已通过原生对照。矩阵中未列出的 Stata 命令和选项会明确报错。

| 命令或语法 | 支持范围 | 未支持范围及限制 | 实现状态 | 验证状态 | 源码与测试 |
| --- | --- | --- | --- | --- | --- |
| `describe`、`codebook`、`list` | 变量结构、常用摘要；`short`、`compact`、`noobs`、`nolabel` 和 `list` 行限定。 | 简化输出；`list` 上限 1,000 显示行；其余选项未实现。 | 部分实现 | describe/list 自动通过；codebook 尚未充分验证。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `count`、`assert` | 支持 `if`、`in`，普通分组前缀按命令限定。 | `assert` 只支持默认失败行为，不支持 `rc0`、`fast`、`null`。 | 部分实现 | 自动通过，包括失败不改变排序。 | [engine](../src/analysis/engine.ts) · [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `generate`、`replace`、`rename`、`keep`、`drop` | 简单表达式、显式存储类型、按变量或样本保留与剔除、单变量改名、分组累计 `sum()`。 | 扩展缺失、下标语法、批量 rename、自动存储提升、`replace` 中时间序列算符未实现。 | 部分实现 | 默认 float、显式类型、条件、累计与回滚自动通过。 | [operations](../src/analysis/operations.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `egen` | `mean`、`total`、`count`、`min`、`max`、`median`、`sd`，支持 `by()` 或命令前缀。 | 其他 egen 函数及子选项未实现。 | 部分实现 | mean、total、sd、分组自动通过；其他组合尚未充分验证。 | [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) |
| `sort`、`gsort`、`by`、`bysort`、`_n`、`_N` | 稳定排序、升降序、组键与组内顺序、组内序号和大小。 | gsort 要求排序键唯一，暂不支持带普通缺失的降序；by 只适用于已定义的命令子集。 | 部分实现 | 唯一序列、分组排序及失败回滚自动通过。 | [engine](../src/analysis/engine.ts) · [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) |
| `preserve`、`restore` | 单层快照、恢复数据值、列、排序、面板设定和元数据。 | 交互不支持 `restore, not`、`restore, preserve`；原生导出会纠正未闭合快照在脚本结束时的自动恢复。 | 部分实现 | 自动通过，验证失败及脚本终止状态。 | [engine](../src/analysis/engine.ts) · [replay](../src/analysis/replay.ts) · [review](../tests/unit/stata-review.test.ts) |
| `collapse` | `mean/sum/count/sd/min/max`，多聚合、显式新变量、`by()`、`cw`、样本限定。 | 数值输入，输出统计量统一 double，属于已知类型差异；权重和其余统计量未实现；清除原时间设定。 | 部分实现 | 附件分组、缺失样本和多聚合自动通过。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) |
| `collapse` 的统计列存储类型 | 用 double 保留计算精度。 | 尚未复现 Stata 按统计量和源类型选择输出存储类型的行为。 | 已知存在缺陷 | 已验证数据值；存储类型没有对齐。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) |
| `duplicates` | `report/list/tag/drop`，`generate()`、有变量列表时 `drop, force`，保留首项。 | `examples`、高级 list 格式未实现；list 最多显示 1,000 行。 | 部分实现 | 附件与失败回滚自动通过。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) |
| `reshape` | 明确 `long/wide`、`i()`、`j()`，普通数字后缀及显式 string 模式。 | 省略 i/j 的逆转、复杂 stub、跨工作表和有冲突的标签规则未实现。 | 部分实现 | 数字后缀宽长双转自动通过；string 尚未充分验证。 | [reshape](../src/analysis/reshape.ts) · [analysis](../tests/unit/analysis.test.ts) |
| `destring`、`tostring`、`encode`、`decode` | replace 或 generate 的已列子集；destring ignore；tostring 9 位以内的可逆整数；生成／读取分类标签。 | 强制损失转换、高级格式及已有编码标签的完整互操作未实现。 | 部分实现 | destring/encode/decode 的代表例自动通过；tostring 尚未充分验证。 | [operations](../src/analysis/operations.ts) · [analysis](../tests/unit/analysis.test.ts) |
| `label`、`format`、`order` | variable、define、values，add/modify/replace/nofix 子集；中文标签、显式 f/e 显示格式；first/last/before/after/alphabetic 移列。 | Unicode 变量名、其他 label 子命令、Stata 全套显示格式与精确栏宽布局未实现。 | 部分实现 | 中文标签、移列、固定小数格式、关联标签修改自动通过；部分可选项尚未充分验证。 | [dataCommands](../src/analysis/dataCommands.ts) · [displayFormat](../src/analysis/displayFormat.ts) · [review](../tests/unit/stata-review.test.ts) |
| `misstable summarize`、`summarize`、`tabstat` | 常用统计、单变量与多变量；summarize detail、tabstat statistics()/columns()，常用选项缩写。 | 无权；tabstat by()、save 和矩阵结果未实现。 | 部分实现 | 基础统计、分位数、缺失与常见 tabstat 已自动核对。 | [statistics](../src/analysis/statistics.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `pwcorr, sig` 的对角线 | 显著性留空，样本量仍可显示。 | 无该显示行为的已知缺陷。 | 已实现 | 自动测试通过。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `correlate`、`pwcorr` | Pearson、整行与成对删除；pwcorr sig、obs、listwise/casewise。 | 不支持权重、选项 bonferroni/sidak、返回相关矩阵。 | 部分实现 | 相关系数、对角线、样本量及成对显著性自动通过。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `tabulate` | 单／双向，missing、nolabel、row、column/col、cell、chi2、nofreq，2×2 exact。 | R×C Fisher、带参数 exact()、权重及其余检验未实现。 | 部分实现 | χ²、列百分比和 Fisher 双侧自动通过；Fisher 单侧按官方公式实现，尚未充分验证。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `ttest`、`ranksum`、`anova` | 单样本、配对、独立组、unequal、Welch 与置信区间；ranksum by()/porder 渐近法；单因素 ANOVA。 | ranksum exact、多因素 ANOVA、复杂对比、加权和其他选项未实现。 | 部分实现 | 独立 SciPy 与 Stata 手册公开示例自动通过。 | [statistics](../src/analysis/statistics.ts) · [groupTests](../src/analysis/groupTests.ts) · [review](../tests/unit/stata-review.test.ts) |
| `regress` | OLS、HC1、单向聚类、aweight/fweight、noconstant、level()；共线省略；支持常用 `i.`／`c.` 因子交互。 | pweight/iweight、多维聚类、HC2/HC3、自选基准级、奇异协方差降秩联合检验未实现。 | 部分实现 | 系数、完整协方差、样本、自由度、p 值、置信区间、权重自动通过。 | [models](../src/analysis/models.ts) · [design](../src/analysis/design.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `logit`、`probit` | 默认极大似然、常规模型协方差、level()、对数似然、伪 R²。 | 权重、稳健/聚类、自动处理完美预测未实现；极端模型可能直接拒绝。 | 部分实现 | 有限模型数值、真实完全分离、极小 p 值和失败保持模型自动通过。 | [models](../src/analysis/models.ts) · [results](../src/analysis/results.ts) · [review](../tests/unit/stata-review.test.ts) |
| `ivregress 2sls` | 普通连续变量，unadjusted、robust HC0、单向 cluster 渐近方差、level()；small 支持 unadjusted/robust。 | small 与 cluster 组合、权重、多向聚类、弱工具诊断及 LIML/GMM 未实现。 | 部分实现 | 默认、robust、cluster、robust small 对照独立投影和得分矩阵；unadjusted small 尚未单独自动验证。 | [models](../src/analysis/models.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `tsset`、`xtset`、`L.`／`F.`／`D.` | 整数面板及时间，delta(#)、clear、单运算符及阶数；窗口缺失不跨时间断档或面板。 | 组合时间运算符、日期单位修饰、自定义频率格式、带缺失索引的声明未实现。 | 部分实现 | 时间与面板边界、断档、无效重复日期及回滚自动通过。 | [dataset](../src/analysis/dataset.ts) · [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) |
| `newey` | 单列已声明的等间隔时间序列，Bartlett 权重 lag()，noconstant、level() 和用样本限定的连续区间。 | 缺口、force、权重及面板 HAC 未实现。 | 部分实现 | lag(0) 与独立 HC1、lag(2) 与独立得分交叉乘积自动通过。 | [models](../src/analysis/models.ts) · [review](../tests/unit/stata-review.test.ts) |
| `xtreg`、`areg` | 传统 FE/RE（RE 可包含时间不变项），FE 的 vce(robust) 与单向 cluster；areg 单吸收组及嵌套聚类；level()；FE 和 areg 的组内共线省略。 | RE robust/cluster、RE 组间或 GLS 设计秩亏、非嵌套 areg cluster、权重、多维吸收/聚类及其他估计器未实现。 | 部分实现 | 官方 RE/FE、含时间不变变量的 RE、FE robust、独立 FE/areg 及小样本聚类矩阵自动通过。 | [panelModels](../src/analysis/panelModels.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `xtsum`、`xttest0`、`hausman` | 普通数值字段面板摘要；传统 RE 的 LM；同一数据和样本的传统 FE/RE Hausman，协方差差矩阵须正定。 | xtsum 时间运算符、一般 Hausman、sigmamore/sigmaless、非正定和降秩版本未实现。 | 部分实现 | 非平衡面板组内组间、正 LM、方差为零边界及正定 Hausman 自动通过。 | [panelDiagnostics](../src/analysis/panelDiagnostics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `estat vif/hettest/ovtest/ic` | 默认 VIF；hettest normal/iid/fstat；RESET 默认拟合值幂次；无权线性及二元似然模型 AIC/BIC。 | hettest mtest、ovtest rhs、加权或稳健诊断、IC 自定义 df/n 等未实现。 | 部分实现 | vif、三种 hettest、RESET 与 IC 基本路径自动通过；hettest rhs/varlist 尚未充分验证。 | [diagnostics](../src/analysis/diagnostics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `predict`、`test`、`lincom` | 已支持模型的预测、部分模型 stdp、OLS 残差；Wald 单系数等式或联合为零、系数线性组合。 | 新数据预测、重排或实质修改估计变量后重新绑定、复杂约束和预报误差 stdf 未实现。 | 部分实现 | 连续预测、样本、自由度及方差、Wald 和回滚自动通过。 | [engine](../src/analysis/engine.ts) · [returned](../src/analysis/returned.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `margins` | 无权 regress/logit/probit；平均预测、连续项 dydx()、普通连续项 at() 标量或显式列表。 | 分类变量离散效应、交互梯度、at() 区间缩写及预测选项未实现。 | 部分实现 | 独立解析梯度、有限差分及给定场景自动通过。 | [margins](../src/analysis/margins.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `estimates` | store、restore、table，当前模型 `.`、存储模型列表、all/*、格式化 b/se/t/p/stfmt、选定标量。 | 星号、eform、keep/drop、模型持久化和其余表设置未实现。 | 部分实现 | 保存恢复、基础表、统计量及同时输出 se/p 自动通过。 | [engine](../src/analysis/engine.ts) · [review](../tests/unit/stata-review.test.ts) |
| `return list`、`ereturn list`、`r()`、`e()`、`display` | 主要数值标量；有有效映射时的 `e(sample)`；display 单标量表达式与 f/e 格式。 | 矩阵、矩阵索引、完整 c()、_b/_se 访问、切换数据后的动态样本绑定、display 控制符未实现。 | 部分实现 | r(N)、e(N)、e(ll)、e(sample)、中文显示、序列与错误历史自动通过。其余标量并非逐个原生核验。 | [returned](../src/analysis/returned.ts) · [engine](../src/analysis/engine.ts) · [review](../tests/unit/stata-review.test.ts) |
| 表达式、宏、`set seed` | 常用算术、比较、逻辑、missing()/inrange()/inlist()、常用数学函数；local/global 字面量、数值 local = expression、标准引用；种子记录到原生脚本。 | 宏扩展函数、嵌套宏、程序、Stata RNG 与随机数函数、`foreach`、`forvalues` 尚未实现。 | 部分实现 | 常用表达式、宏与样本测试通过；种子脚本语义尚未原生执行。 | [syntax](../src/analysis/syntax.ts) · [expression](../src/analysis/expression.ts) · [review](../tests/unit/stata-review.test.ts) |
| 附加数据操作 | 尚无跨文件 Stata 命令。 | `append`、`merge`、`recode`、`use/save`、复杂导入及脚本 I/O 无执行器。 | 未实现 | merge 的显式拒绝通过；这些功能本身未验证。 | [syntax](../src/analysis/syntax.ts) · [analysis](../tests/unit/analysis.test.ts) |

## 已知差异与后续工作

- 共线性按当前顺序与数值容差判断，输出简化的 `0 (omitted)`。Stata 的因子基准、空单元和部分奇异协方差 Wald 检验有额外规则，复杂情况下可能保留不同的等价列或给出部分约束检验。
- 后估计以估计时的解释变量、因变量和观测映射为准。可追加预测变量、修改无关列及调整列顺序。需要按新变量值预测或重新排列观测时，当前要求重新估计。Stata 支持更广的样本外预测和数据绑定。
- 导入为浏览器规范化的 double 或字符串。普通缺失 `.` 的比较按 Stata 语义，扩展缺失 `.a–.z` 会明确报错。统计表、数值格式宽度、`collapse` 的统计字段存储类型和可查询的返回值集合与 Stata 仍有差异。
- Fisher R×C 需要经验证的网络算法。复杂 Hausman、随机效应稳健方差和 IV 小样本聚类需要独立自由度基准或原生输出；现阶段对不支持的组合报错。跨文件命令需有明确的数据权限、格式和复现来源。循环和宏函数还需要分块执行与错误恢复模型。
- `newey` 只接受连续有效样本。二元模型对极端概率、分离或不收敛宁可报告错误。近奇异矩阵、极大尺度差异和双精度下溢仍限制可估计范围。

## do 文件与复现

应用的「生成 do 文件」和「复现包」共用同一脚本。脚本记录源文件、工作表与范围，使用复现包中的 `analysis-input.csv` 重建浏览器中的初始数据，然后按顺序执行成功命令。失败命令保留在交互历史和 TXT，可执行脚本中仅保留成功步骤。有序重放会使用原生稳定排序。未闭合的 preserve 在脚本末尾增加 `restore, not` 保留相同的最终工作数据；退出脚本后，原生 Stata 不保留浏览器的交互快照。表头含引号、宏字符或控制字符的初始标签以及零行初始数据仍无法自动生成脚本。生成内容、工作簿转换后的依赖数据、命令顺序及失败排除已经自动核对。开发环境无原生 Stata，尚未在本机执行导出脚本。[脚本生成](../src/analysis/replay.ts) · [原生验收驱动](../tests/stata/review.do)

## 独立参考与实际验收

完整工作簿读取和独立基准由 openpyxl、NumPy、SciPy 生成。覆盖了相关矩阵、回归协方差和区间、小样本聚类、时间序列 HAC、极小尾概率、模型似然、非平衡面板、卡方和精确检验。公开 Stata 手册的固定效应聚类、含时间不变项的随机效应及 LM 示例使用官方 NLSWORK 文件比对。合成面板另覆盖组长不一、正 LM、正定 Hausman。原始数据文件和参考 JSON 随测试保留，算法不读取测试答案。[独立生成器](../tests/stata/review_reference.py) · [工作簿回归测试](../tests/unit/stata-review.test.ts)

- `npm run typecheck` 和 `npm run build` 通过。项目未定义 lint 命令。
- 执行含公开示例与本地对照文件生成的完整单元测试，以及 Chromium 端到端测试。测试命令和结果见[验收记录](../tests/stata/README.md)。
- 公开手册值和独立计算属于对照参考。当前环境实际 Stata 执行次数为 0，不能将构建或浏览器通过视为原生 Stata 通过。
