# Stata 兼容性报告

本轮已按 Stata 19 官方定义增补兼容范围。生产 Chromium 共执行 T001–T240，240 项通过独立核对。已完成范围、未支持组合和复现边界分列于新增报告。[完成报告](STATA_EXPANSION_COMPLETED.md) · [缺陷和编号](STATA_TEST_DEFECTS.md) · [剩余功能](STATA_REMAINING_COMPATIBILITY.md)

本报告涵盖第一轮人工验收 001–084 及第二阶段回归验收。第二阶段基线为 `9a3d5a4`。用户第二轮操作编号为 086–274，275 及以后为待验收范围。输入使用用户提供的完整 **10 行 × 30 字段**印尼国际收支工作簿。导入、统计计算、会话状态和脚本生成均在浏览器本地运行。可用范围以以下矩阵为准。[验收数据与参考计算](../tests/stata/fixtures) · [项目测试说明](../tests/stata/README.md)

针对 Stata 19 官方手册的逐领域对照、本轮修复和开发优先级，见[官方文档兼容性审计](STATA_COMPATIBILITY_AUDIT.md)。

## 源码审计范围

Worker 读取表格和管理导入快照。命令词法、样本限定与表达式分别在解析模块实现，会话引擎管理操作提交、保留快照、当前与命名模型、标量和宏。矩阵分解、分布、模型与诊断在独立模块执行。导出读取初始快照和成功命令历史。已有资料库、表格清洗及保存流程继续由原模块处理。[Worker](../src/analysis/analysis.worker.ts) · [解析器](../src/analysis/syntax.ts) · [会话](../src/analysis/engine.ts) · [矩阵](../src/analysis/linearAlgebra.ts) · [复现](../src/analysis/replay.ts)

## 第一阶段审计与修复

第二阶段的逐项核实、测试结果与性能记录见[第二阶段交付说明](stata-phase2.md)。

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
| `generate`、`replace`、`rename`、`keep`、`drop` | 显式存储类型、条件与分组累计，变量下标、逐行 replace 与常用自动存储扩宽；支持单变量和显式成组 rename、变量范围及 * / ?。 | 多模式或通配符 rename、部分自动存储与格式规则有差异。 | 部分实现 | 自动核查分组、变量下标、时间断档、改名、自动扩宽和失败回滚。 | [operations](../src/analysis/operations.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `egen` | 聚合 mean/total/count/min/max/median/sd；新增 rowtotal/rowmean/rowmin/rowmax/rowsd/rowmedian/rowmiss/rownonmiss、group、tag、rank。group、tag、rowtotal 支持 missing；rank 使用平均秩。 | rowmiss/rownonmiss 字符串选项、group 标签及 rank 其他并列处理未实现。 | 部分实现 | 工作簿及合成数据验证组顺序、全缺失行、带缺失组及 double/float。 | [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `sort`、`gsort`、`by`、`bysort`、`_n`、`_N` | 普通升序、asc/desc gsort、并列键、降序数值缺失默认置尾，支持 mfirst 以及 by/bysort 与组内顺序。 | gsort 并列项浏览器保持原序，Stata 并列顺序可能不同；同键 bysort 中 _n 受限制。 | 部分实现 | 升降序、缺失、累计及组范围自动通过。 | [engine](../src/analysis/engine.ts) · [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `preserve`、`restore` | 单层快照、跨批次与命令失败后保留，restore, not 和 restore, preserve；恢复完整数据及元数据，模型独立。 | 浏览器交互快照随数据源会话结束而释放。原生脚本退出和网页交互的快照作用域不同。 | 部分实现 | 完整工作簿单元与生产浏览器覆盖失败、跨提交、duplicates drop 和恢复。 | [engine](../src/analysis/engine.ts) · [replay](../src/analysis/replay.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `collapse` | mean/sum/count/sd/min/max/median/first/last/firstnm/lastnm、by()、cw，支持更有区分的数值存储。 | 权重、百分位数及其他统计量未实现；不同源存储和统计量的原生提升规则尚未全面核验。 | 部分实现 | 现有工作簿与新增混合类型测试通过。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `collapse` 的统计列存储类型 | count 使用 long；极值和首末值沿用源类型；mean/sum/sd/median 使用源 double 或默认 float，溢出提升为 double。 | 没有逐组合对照原生存储选择和标签继承。 | 部分实现 | 程序的存储规则与舍入单元通过；原生存储兼容尚未充分验证。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `duplicates` | `report/list/tag/drop`，`generate()`、有变量列表时 `drop, force`，保留首项。 | `examples`、高级 list 格式未实现；list 最多显示 1,000 行。 | 部分实现 | 附件与失败回滚自动通过。 | [dataCommands](../src/analysis/dataCommands.ts) · [review](../tests/unit/stata-review.test.ts) |
| `reshape` | 显式 i()/j() 的 long/wide、常见数字后缀及 string，使用本会话上一次 reshape 配置的无参数逆向操作。 | 复杂 @ stub、前导零数字后缀、不同源存储类型组合以及跨 DTA 保存 reshape 声明未实现。 | 部分实现 | 完整工作簿 290 个值、顺序、键和类型逐项核查。 | [reshape](../src/analysis/reshape.ts) · [analysis](../tests/unit/analysis.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `destring`、`tostring`、`encode`、`decode` | generate()/replace、ignore()、destring force，tostring 的 f/e 格式和精度检查，encode/decode 及现有 label()、noextend。 | 值标签的自动扩展、显示格式全覆盖、自动小数点与百分号转换未实现。 | 部分实现 | 强制转换和中文标签互操作自动通过，其他选项组合尚未充分验证。 | [operations](../src/analysis/operations.ts) · [analysis](../tests/unit/analysis.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `label`、`format`、`order` | label variable/define/values/dir/list/drop/data/copy；format 的 %w.df、%w.de、%td/%tm/%tq 默认格式；order 第一／最后及字段排序。 | label save 与完整 Stata 显示格式未实现。 | 部分实现 | 标签关联及导出、中文标签、格式和顺序自动通过。 | [dataCommands](../src/analysis/dataCommands.ts) · [displayFormat](../src/analysis/displayFormat.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `misstable summarize`、`summarize`、`tabstat` | 缺失摘要、summarize, detail；tabstat 的 by()/save/casewise/missing/nototal 和常用统计量；返回 r(StatTotal)、分组矩阵与 r(name#)。 | 权重及其他选项未实现；含缺失的返回矩阵可查看及读取，矩阵算术会明确拒绝。 | 部分实现 | 统计量、分组、样本剔除、缺失矩阵元素及矩阵维度自动通过。 | [statistics](../src/analysis/statistics.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `pwcorr, sig` 的对角线 | 显著性留空，样本量仍可显示。 | 无该显示行为的已知缺陷。 | 已实现 | 自动测试通过。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `correlate`、`pwcorr` | 完整案例或成对 Pearson；pwcorr 的 sig、obs、listwise、Bonferroni/Šidák；correlate 的 covariance 与非缺失 r(C)。 | 权重及含缺失矩阵的某些运算未实现。 | 部分实现 | 样本、相关系数、极小 p 值及 r(C) 元素自动通过。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `tabulate` | 单／双向，missing、nolabel、row、column/col、cell、chi2、nofreq，2×2 exact。 | R×C Fisher、带参数 exact()、权重及其余检验未实现。 | 部分实现 | χ²、列百分比和 Fisher 双侧自动通过；Fisher 双侧、单侧和列联表比例在本轮 T075–076 通过。 | [statistics](../src/analysis/statistics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `ttest`、`ranksum`、`anova` | 单样本、配对及完整成对返回量、独立组、unequal、Welch 与置信区间；ranksum by()/porder 渐近法；单因素 ANOVA。 | ranksum exact、多因素 ANOVA、复杂对比、加权和其他选项未实现。 | 部分实现 | 独立 SciPy 与 Stata 手册公开示例自动通过。 | [statistics](../src/analysis/statistics.ts) · [groupTests](../src/analysis/groupTests.ts) · [review](../tests/unit/stata-review.test.ts) |
| `oneway` | 无权单因素 ANOVA、tabulate 组汇总、Bartlett、missing/nolabel/noanova、Bonferroni 配对与 ANOVA 矩阵。 | 权重、Scheffé、Šidák 等其他选项未实现。 | 部分实现 | 工作簿对照 SciPy，另复核官方苹果树例。 | [groupTests](../src/analysis/groupTests.ts) · [专项测试](../tests/unit/stata-audit.test.ts) |
| `regress` | 普通 OLS，aweight、fweight、pweight、HC1 robust、单向 cluster；无权 HC2/HC3；i.、c.、有效的 ib#. 及受支持的 #/##，省略共线项。 | iweight、多向聚类、加权或聚类 HC2/HC3、dfadjust/hansen 及更复杂因子展开未实现。 | 部分实现 | 公开样例、NumPy/SciPy 的系数、完整协方差、p 值、区间、有效样本、自由度与 F 检验通过。 | [models](../src/analysis/models.ts) · [design](../src/analysis/design.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `logit`、`logistic`、`probit` | 默认极大似然、标准协方差、level()、伪 R²、常规 fweight、无权稳健及单簇 VCE、OR 与分类诊断。 | 其他权重、加权稳健和自动处理完美预测未实现。极端模型会明确拒绝计算。 | 部分实现 | 有限模型数值、真实完全分离、极小 p 值和失败保持模型自动通过。 | [models](../src/analysis/models.ts) · [results](../src/analysis/results.ts) · [review](../tests/unit/stata-review.test.ts) |
| `ivregress 2sls` | 普通连续变量，unadjusted、robust HC0、单向 cluster 渐近方差、level()；small 支持 unadjusted/robust/单簇。支持结构残差、estat firststage（含 all、forcenonrobust）、经典 overid/endogenous。 | 权重、多向聚类、Stock–Yogo 临界值、弱工具稳健检验、稳健内生性/超识别及 LIML/GMM 未实现。 | 部分实现 | 默认、robust、cluster、robust small 对照独立投影和得分矩阵。第一阶段另对照官方住房例和 SciPy。T141–160 覆盖 unadjusted small、单簇与经典诊断。 | [models](../src/analysis/models.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `tsset`、`xtset`、`L.`／`F.`／`D.`／`S.` | 整数面板及时间，delta(#)、clear、差分/滞后组合，使用面板内精确时间键。 | 完整时间算符列表、日期单位修饰、自定义频率格式和带缺失索引的声明未实现。 | 部分实现 | 时间与面板边界、断档、无效重复日期及回滚自动通过。 | [dataset](../src/analysis/dataset.ts) · [operations](../src/analysis/operations.ts) · [review](../tests/unit/stata-review.test.ts) |
| `newey` | 单列已声明的等间隔时间序列，Bartlett 权重 lag()，noconstant、level() 和用样本限定的连续区间。 | 缺口、force、权重及面板 HAC 未实现。 | 部分实现 | lag(0) 与独立 HC1、lag(2) 与独立得分交叉乘积自动通过。 | [models](../src/analysis/models.ts) · [review](../tests/unit/stata-review.test.ts) |
| `xtreg`、`areg` | 传统 FE/RE 及常规 BE，FE 和 RE 的稳健、单向 cluster 及面板分量预测；areg 单吸收组及嵌套聚类；level()；FE 和 areg 的组内共线省略。 | RE 组间或 GLS 设计秩亏、非嵌套 areg cluster、权重、多维吸收/聚类及其他估计器未实现。 | 部分实现 | 官方 RE/FE、含时间不变变量的 RE、FE robust、独立 FE/areg 及不平衡 RE 的嵌套聚类矩阵自动通过。 | [panelModels](../src/analysis/panelModels.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `xtsum`、`xttest0`、`hausman` | 普通数值字段面板摘要；传统 RE 的 LM；同一数据和样本的传统 FE/RE Hausman，协方差差矩阵须正定。 | xtsum 时间运算符、一般 Hausman、sigmamore/sigmaless、非正定和降秩版本未实现。 | 部分实现 | 非平衡面板组内组间、正 LM、方差为零边界及正定 Hausman 自动通过。 | [panelDiagnostics](../src/analysis/panelDiagnostics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `estat vif/hettest/ovtest/ic` | 默认 VIF；hettest normal/iid/fstat；RESET 默认拟合值幂次；无权线性及二元似然模型 AIC/BIC。 | hettest mtest、ovtest rhs、加权或稳健诊断、IC 自定义 df/n 等未实现。 | 部分实现 | vif、三种 hettest、RESET 与 IC 基本路径自动通过；hettest rhs/varlist 尚未充分验证。 | [diagnostics](../src/analysis/diagnostics.ts) · [review](../tests/unit/stata-review.test.ts) |
| `predict`、`test`、`lincom` | 受支持模型的预测与 stdp，OLS 和 IV 结构残差、常规无权 OLS stdf；单系数等式、联合 Wald 与线性组合。 | 支持 OLS 重排与样本外点预测、testparm 的简单因子与独立常数限制。修改估计变量后重新绑定、稳健/加权 stdf 及复杂约束未实现。 | 部分实现 | 完整工作簿逐观测 stdp/stdf，连续预测、回滚及现有 Wald 路径通过。 | [engine](../src/analysis/engine.ts) · [returned](../src/analysis/returned.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `margins` | 无权 regress/logit/probit；平均预测、分类边际量、分类组合、dydx() 的离散差分与连续交互导数、at() 标量、列表和区间、if、over、连续 atmeans、predict(xb)、简单配对、post、Delta 矩阵和单轴 marginsplot。 | 复杂可估性、带权边际、因子 atmeans、多个绘图维度和其他预测选项未实现。 | 部分实现 | 独立解析梯度、有限差分及给定场景自动通过。 | [margins](../src/analysis/margins.ts) · [analysis](../tests/unit/analysis.test.ts) · [review](../tests/unit/stata-review.test.ts) |
| `estimates` | store/restore/dir/drop/clear/table；支持表的基本统计量及 FE/RE 组内外 R²、组数和方差分量。 | 表格 star/eform/keep/drop、模型 save/load 及其他选项未实现；FE/RE 没有普通 e(r2)。 | 部分实现 | 模型切换、活动模型、目录、删除、清空及面板统计量自动通过。 | [engine](../src/analysis/engine.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `return list`、`ereturn list`、`r()`、`e()`、`display` | 主要标量、e(sample)、_b[]/_se[]、部分 c()、单标量 display 与 f/e 格式。 | 显示控制符、完整方程语法、完整 c()、切换数据后的动态绑定未实现。 | 部分实现 | 活动模型切换、因子与交互项、权重语法消歧及错误索引自动通过。 | [returned](../src/analysis/returned.ts) · [engine](../src/analysis/engine.ts) · [review](../tests/unit/stata-review.test.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |

| 标量、矩阵与索引 | scalar 表达式、matrix 字面量、同维加减、矩阵乘积、已命名矩阵索引、el()、转置、matrix list、具名 e(b)/e(V) 含共线零行列、矩阵行列名、前置标量乘法、正定 invsym、det、trace 及相关和 tabstat 矩阵。 | 缺失矩阵元素算术、完整矩阵标量混合、广义 invsym、通用方程条带和 Mata 未实现。 | 部分实现 | 工作簿协方差、相关、基础矩阵计算与错误回滚通过。 | [matrices](../src/analysis/matrices.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| 表达式与 set seed | mod()、常用数学与字符串函数、变量下标、语法限定与返回值；种子可重复控制 runiform()。 | 支持 .a–.z 和常用日历函数。Stata 原生 RNG 与多个生成器未实现。应用与 Stata 的逐值随机流不同。 | 部分实现 | 表达式、下标、种子重复性与失败后随机状态回滚通过。 | [expression](../src/analysis/expression.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| do、块和宏 | 本地 UTF-8 do，foreach in/of varlist/local/global/numlist、整数 forvalues、if/else、while、嵌套块、局部宏作用域、全局宏、常用嵌套引用、: word count、小型 rclass/args、do 参数、unab、numlist、注释和续行，capture/quietly/noisily、_rc、取消及保护。 | #delimit、一般自定义程序、Mata、compound quotes、全套宏函数和完全相同的错误码未实现。 | 部分实现 | 单元及生产浏览器验证块、失败停止、成功步骤导出、Worker 取消与后续运行。 | [script](../src/analysis/script.ts) · [engine](../src/analysis/engine.ts) · [e2e](../tests/e2e/archive.spec.ts) |
| save、use、append、merge、tempfile | 会话 DTA 118 文件层；save, replace／use, clear 与选列/观测限定；多文件 append，keep()/force/generate()；merge 1:1/1:m/m:1，keep()、keepusing()、update、replace、assert()、generate()、nogen、非键 force；tempfile 本地宏。 | 旧版／119、strL、数据集特征、一般路径、外部写入、m:m 和完整原生元数据仍未实现。 | 部分实现 | 与 pandas 双向解码，合并键、keep() 与 keepusing() 组合、缺失、权限、回滚与复现包自动通过。 | [files](../src/analysis/dataFiles.ts) · [DTA](../src/analysis/dta.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| isid、recode | 当前数据唯一性、sort/missok；数值、范围、缺失、else 和 generate()，遵循先匹配规则。 | 支持 isid using 及 recode, generate() 的整数值标签。recode test 和更复杂列表未实现。 | 部分实现 | 重复、缺失、异常回滚与区间重编码通过。 | [recode](../src/analysis/recode.ts) · [phase2 单元](../tests/unit/stata-phase2.test.ts) |
| `prtest`、`spearman`、`ktau`、`signrank` | 无权比例检验、两变量秩相关及有符号秩。 | 复杂选项及更大规模精确符号秩未实现。 | 部分实现 | T070–074、T080 生产独立验收。 | [代码](../src/analysis/rankAndProportion.ts) |
| `poisson`、`glm` | Poisson 带 offset/exposure、IRR、gof、预测；GLM 三种规范链接、离散族稳健和聚类。 | 其他分布、非规范链接、尺度选项、连续族稳健和权重未实现。 | 部分实现 | T181–200 生产独立验收。 | [代码](../src/analysis/glm.ts) |
| `dfuller`、`var`、`varstable`、`vargranger` | ADF 三种设定及 25–250 个有效观测的临界值；基础 VAR、dfk、方程预测、稳定性和 Granger。 | drift、范围外临界值、外生变量、复杂时间序列预测未实现。 | 部分实现 | T221–234 生产独立验收。 | [代码](../src/analysis/timeModels.ts) |
| `bootstrap`、`jackknife` | 普通 OLS 系数、独立抽样与删行或删簇。 | 一般估计器、分层重抽样、原生随机流和高级区间未实现。 | 部分实现 | T235–240 逐次抽样和数值验收。 | [代码](../src/analysis/resampling.ts) |
| 尚未实现的高级选项 | 其余核心命令已有的子集见上表。 | 复杂边际可估性、一般 Hausman、稳健 IV 内生性和超识别、LIML/GMM、复杂时间频率、R×C Fisher、ranksum exact、多因素 ANOVA、estat imtest、estimates save/load。 | 未实现 | 未进行这些选项的数值验收。 | [第二阶段交付说明](stata-phase2.md) |

## 已知差异与后续工作

- 共线性按当前顺序与数值容差判断，输出简化的 `0 (omitted)`。Stata 的因子基准、空单元和部分奇异协方差 Wald 检验有额外规则，复杂情况下可能保留不同的等价列或给出部分约束检验。
- 后估计以估计时的解释变量、因变量和观测映射为准。可追加预测变量、修改无关列及调整列顺序。OLS 支持按稳定身份重排后继续预测。修改所需变量、其他模型重排或换数据时的绑定仍有限。
- 表格导入为浏览器规范化的 double 或字符串，DTA 则保留支持的存储类型。普通缺失 `.` 和扩展缺失 `.a–.z` 分开表示。DTA 值标签中的扩展缺失代码仍未支持。统计表、数值格式宽度、`collapse` 的统计字段存储类型和可查询的返回值集合与 Stata 仍有差异。
- Fisher R×C 需要经验证的网络算法。复杂 Hausman 和 IV 弱工具稳健诊断仍需要独立基准。跨文件权限、格式与脚本执行范围见上表。
- `newey` 只接受连续有效样本。二元模型对极端概率、分离或不收敛宁可报告错误。近奇异矩阵、极大尺度差异和双精度下溢仍限制可估计范围。

## do 文件与复现

「生成 do 文件」与复现 ZIP 使用相同脚本。脚本声明 version 19.0，通过 analysis-input.csv 重建分析输入，再依序执行成功命令。已导入 DTA 放在 ZIP 根目录，会话内命名的输出副本放在 outputs/，中间 tempfile 在重放时重新生成。请在 ZIP 的全新解压目录运行，以免同名输出已存在。do 循环按实际执行的成功步骤展开，失败语句留在历史和 TXT。失败操作已经改变会话数据时会阻止输出有缺口的脚本。未闭合的交互快照在脚本末尾以 restore, not 保留当前数据。随机流、gsort 并列顺序和 DTA 数据集特征存在明确的复现限制。仍拒绝导出空工作表和含未支持宏字符或引号的初始列标签。原生 Stata 实跑由用户后续验收。[脚本生成](../src/analysis/replay.ts) · [第二阶段交付说明](stata-phase2.md)

## 独立参考与实际验收

完整工作簿读取和独立基准由 openpyxl、NumPy、SciPy 生成。覆盖了相关矩阵、回归协方差和区间、小样本聚类、时间序列 HAC、极小尾概率、模型似然、非平衡面板、卡方和精确检验。公开 Stata 手册的固定效应聚类、含时间不变项的随机效应及 LM 示例使用官方 NLSWORK 文件比对。合成面板另覆盖组长不一、正 LM、正定 Hausman。原始数据文件和参考 JSON 随测试保留，算法不读取测试答案。[独立生成器](../tests/stata/review_reference.py) · [工作簿回归测试](../tests/unit/stata-review.test.ts)

- `npm run typecheck` 和 `npm run build` 通过。项目未定义 lint 命令。
- 执行含公开示例与本地对照文件生成的完整单元测试，以及 Chromium 端到端测试。测试命令和结果见[验收记录](../tests/stata/README.md)。
- 公开手册值和独立计算属于对照参考。当前环境实际 Stata 执行次数为 0，不能将构建或浏览器通过视为原生 Stata 通过。
