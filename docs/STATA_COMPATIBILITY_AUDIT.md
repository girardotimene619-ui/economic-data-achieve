# Stata 兼容性审计

## 结论与审计边界

项目提供在浏览器本地完成经济数据整理、基础统计和部分计量模型的工作台。它有独立的 Stata 风格解释器、估计实现和复现导出。兼容性须分别检验语法、样本构造、数值算法、存储返回值和脚本重放。命令成功运行只能说明相应入口接受了这次输入。

审计从数据表示、命令分派、样本标记、模型设计矩阵、方差估计、结果状态和文件重放逐层追踪源码，再对照 Stata 19 官方手册的 Syntax、Options、Stored results、Methods and formulas 及适用例子。当前在线手册含标为 **StataNow** 的增量功能，后文将其作为版本边界记录。原生 Stata 本轮未执行。公开手册示例、独立 NumPy／SciPy 和应用测试分别列明。已确认的普通浮点舍入，如默认 `float` 写回，按存储语义处理。

**结论优先级**。首先解决可能静默改变样本、统计量或返回值的差异，尤其是时间周期校验、配对检验返回值和模型观测映射。其次扩大面板、推断、脚本和跨文件可复现覆盖。调查设计、多层、贝叶斯和高级图形属于独立能力，留在评估清单中。

| 标记 | 审计含义 |
| --- | --- |
| 已实现 | 官方行为的所列子集有实际代码。覆盖组合由验证列限定。 |
| 部分 | 命令或领域有实现，官方选项、条件组合或返回对象仍有缺口。 |
| 差异 | 已能定位同类输入的不同语义、结果、状态或输出。 |
| 未实现 | 无相应估计器、解析或执行路径。 |
| 待验证 | 有实现或算法线索，现有证据不足以确认原生行为。 |

### 架构与复核范围

| 入口或层 | 复核的实际路径 |
| --- | --- |
| 分析界面与执行边界 | 分析界面将表、DTA 或 do 交给本地 Worker。文件、变量和执行结果通过消息传递。Worker 持有工作数据和会话输入，不向远程统计服务发送。直接文件选择和取消脚本均有浏览器测试。 [页面](../src/features/analysis/Analysis.tsx) · [Worker](../src/analysis/analysis.worker.ts) |
| 数据、模型与返回值 | 工作表解析成 `Data`，解析器拆分样本限制、权重、命令和选项。`AnalysisEngine` 管工作数据、局部和全局宏、快照、活动与存储模型、`r()`/`e()` 及矩阵。大多变更在副本计算成功后提交。预测回调绑定估计快照。 [表格解析](../src/services/tabular/table.ts) · [Data](../src/analysis/dataset.ts) · [引擎](../src/analysis/engine.ts) · [模型观测匹配](../src/analysis/returned.ts) |
| 算法与数值误差 | 设计矩阵用显式编码构造，最小二乘、秩检测、逆矩阵和协方差用矩阵分解与聚类分数计算。正态 CDF、t/F/卡方尾概率由统计函数库计算。现有测试覆盖普通和稳健 OLS、IV、FE/RE、分布上尾、数值共线性和若干异常样本。 [设计矩阵](../src/analysis/design.ts) · [矩阵算法](../src/analysis/linearAlgebra.ts) · [概率算法](../src/analysis/results.ts) · [既有参考测试](../tests/unit/stata-review.test.ts) |
| 文件和重放 | 工作数据文件保存在有显式用户输入的会话工作区。ZIP 打包分析初始快照、日志、可执行脚本和 DTA 依赖。脚本按成功执行的路径写出，并声明随机流差异等已知条件。 [DTA](../src/analysis/dta.ts) · [会话文件](../src/analysis/dataFiles.ts) · [重放](../src/analysis/replay.ts) |

## 一、数据进入、存储与连接

| 功能 | Stata 官方行为 | 项目现状、差异及验证 | 官方章节与源码 |
| --- | --- | --- | --- |
| 工作簿、分隔文本 | `import excel` 可选工作表、命名单元格范围和表头。`import delimited` 有字段范围、分隔符、编码、类型等选项。 | **部分、差异**。界面支持 XLS/XLSX 和 UTF-8 CSV 的工作表、物理表头和数据行范围。按列推断 numeric double 或字符串，非 ASCII 表头通常改用 ASCII 名称，原表头转变量标签。无同名 Stata 命令、多种文本编码、单元格列范围和覆盖类型策略。既有浏览器测试覆盖多工作表和范围。 | [import excel 的 Syntax、Options][iexcel] · [import delimited 的 Options][idelim] · [table](../src/services/tabular/table.ts) · [loadData](../src/analysis/dataset.ts) |
| DTA 互换 | 原生支持版本化 DTA，版本 118 定义类型、标签、数据、长字符串、特征等二进制区段。`saveold` 面向旧版本。 | **部分、待验证**。读取 118 的 LSF/MSF，写出 LSF。pandas 已双向核查 LSF 的中文、数值、普通缺失和值标签。MSF 分支尚无独立文件验收。`strL`、Unicode 变量名、扩展缺失、数据集标签和特征、旧版本及 119 不互换。读写设有 64MiB、100 万行和 500 万单元格等工作区上限。 | [DTA 118 格式][dta] · [save 的 Syntax、Options][dsave] · [DTA 读写](../src/analysis/dta.ts) · [pandas 测试](../tests/stata/phase2_reference.py) |
| 文件权限、`save/use/tempfile` | Stata 从可访问路径装载或保存数据，`use` 可选变量或观测。临时名字由 Stata 管理。 | **部分、设计差异**。只访问用户显式导入和当前内存会话中保存的文件。支持 `save, replace`、`use, clear`、`tempfile` 的基本路径。拒绝任意路径、URL、多文件名、`use` 选择子集。会话权限是产品边界，跨平台复现依靠 ZIP。 | [use 的 Syntax][duse] · [save 的 Options][dsave] · [Macro 的 Temporary variables and files][pmacro] · [文件层](../src/analysis/dataFiles.ts) |
| `append` 与 `merge` | `append` 支持多个 using、来源标志、`keep()`。`merge` 支持主键基数、`keepusing()`、`assert()`、`update/replace` 和合并结果。 | **部分**。单个 using，append 支持 `force/generate()`。merge 1:1、1:m、m:1 支持 `keep`、`keepusing`、`nogen`、非键 `force`，主数据匹配值优先。`assert/update/replace`、m:m、顺序合并及其他选项缺失。既有回归检验重复键、缺失键、冲突、投影及回滚。 | [append 的 Syntax、Options][dappend] · [merge 的 Options、Treatment of overlapping variables][dmerge] · [文件层](../src/analysis/dataFiles.ts) · [文件测试](../tests/unit/stata-phase2.test.ts) |
| 多数据集工作模式与完整性 | frames 同时维护多个内存数据集，`frame change` 切换，`frlink/frget` 链接。`datasignature` 校验数据签名。 | **未实现**。一个工作数据集加会话文件与单层 preserve。ZIP 快照不是多帧链接，新工作范围会建立新会话。尚无签名级复现校验。 | [frames 的 Syntax、Summary of commands][frames] · [datasignature 的 Description][signature] · [引擎文件流程](../src/analysis/engine.ts) · [复现](../src/analysis/replay.ts) |
| 变量类型、缺失、Unicode | Stata 数值类型区分 `.` 与 `.a–.z`，扩展值在有限数值及 `.` 之后。字符串以空串表示缺失，原生支持 Unicode 名称与字符串。 | **部分、差异**。JS 数据承载有限数值、字符串和 `null`，仅有普通缺失。工作表导入在判断整列类型前就拒绝形似扩展缺失的文本。字符串可存 Unicode，命令或 DTA 变量名限 ASCII。扩展缺失影响排序、条件、合并、缺失报告和复现，不能逐命令零散补足。 | [U 12 Data，Missing values 和 Variable names][u12] · [U 13 Functions and expressions][u13] · [Data、storeValue](../src/analysis/dataset.ts) · [isName](../src/analysis/syntax.ts) |
| 类型提升、日期与显示 | `replace` 自动提升存储并可指定 `nopromote`。日期、时间有整数编码及 `%td/%tm/%tc` 等显示格式。 | **部分、差异**。常见数值及字符串提升有实现，`nopromote` 缺失。DTA 可保留日期格式字符串，但显示函数只格式化 f/e 子集，日期类型、显示和日历换算未贯通。不能把 XLSX 日期表现等同 Stata 日期刻度。 | [generate 的 Syntax、Options][generate] · [Datetime 的 Overview][datetime] · [format 的 Syntax][format] · [替换](../src/analysis/operations.ts) · [显示](../src/analysis/displayFormat.ts) |
| 标签、顺序、唯一性 | `label` 支持数据及变量标签和可管理的值标签。`order` 可按位置或字母顺序排列，`isid` 可检验当前或 using 数据。 | **部分**。变量、值标签、定义、查看与删除，order 常用选项及当前数据 `isid, missok sort` 可用。数据集标签、label copy/save、isid using 缺失。值标签、类型、唯一性失败回滚已有测试。 | [label 的 Syntax][labels] · [order 的 Options][order] · [isid 的 Syntax][isid] · [元数据](../src/analysis/dataCommands.ts) · [唯一性](../src/analysis/recode.ts) |

## 二、命令语言、工作状态与复现

| 功能 | Stata 官方行为 | 项目现状、差异及验证 | 官方章节与源码 |
| --- | --- | --- | --- |
| 限定符、缩写、`by` | 语言语法支持按命令允许的 `if/in`、权重、选项、前缀、因子和时间序列 varlist。许多命令或选项支持合法缩写。 | **部分**。解析器对限定符分段并由命令校验，用明确白名单处理选项和部分缩写，拒绝未知组合。普通 varlist 支持范围、通配符、缩写。模型 varlist 走独立解析，普通连字符范围和完整因子语法未贯通。`bysort` 有稳定化处理，顺序依赖的并列 `_n` 被拒绝。 | [U 11 Language syntax，varlist、prefix 与 weight][u11] · [by 的 Syntax][by] · [解析器](../src/analysis/syntax.ts) · [模型项](../src/analysis/design.ts) · [引擎分组](../src/analysis/engine.ts) |
| 表达式、函数、随机状态 | 官方函数含范围、逻辑、字符串、Unicode、日历、分布、伪随机和矩阵接口。默认使用 64 位 Mersenne Twister。 | **部分、差异**。解析支持四则、比较、逻辑、常用数学及少量字符串函数、下标、`runiform()`。种子可在连续会话控制确定性序列，脚本也保留 seed，浏览器的 32 位发生器不同于 Stata。`set rng`、随机状态导入、`rnormal()`、复杂日期和 Unicode 函数缺失。 | [Functions Reference Manual 的分类目录][fn] · [set seed 的 Remarks and examples][seed] · [表达式](../src/analysis/expression.ts) · [种子和宏状态](../src/analysis/engine.ts) |
| 脚本、宏和错误处理 | `do/run`、块、宏及程序支持各自的作用域、参数、扩展宏函数和 Stata 返回码。`capture` 与 `quietly` 控制错误或输出。 | **部分、差异**。基本 `foreach/forvalues/if/else/while`、嵌套、显式 do、注释及续行、有限宏扩展、`capture/_rc` 和 quiet/noisy 可用。有执行步数和递归限制、Worker 可在步骤之间取消。多种错误统一为 198，缺少 `program/args`、阐释器式 `version`、完整 `of numlist/newlist`、复合引号、`#delimit` 与用户 ado。 | [do 的 Description][do] · [foreach 的 Syntax][foreach] · [forvalues 的 Syntax][forvalues] · [macro 的 Syntax][pmacro] · [capture 的 Remarks][capture] · [脚本语法](../src/analysis/script.ts) · [执行器](../src/analysis/engine.ts) |
| 标量、矩阵及结果状态 | Stata 区分 r-class 与 e-class，矩阵包含行列名称、方程条带和元数据。程序可使用 `return/ereturn` 发布结果。 | **部分、差异**。基础标量、矩阵字面量、加减乘、转置、索引、有限的 `r()`/`e()`、`_b[]/_se[]` 和返回矩阵可用。当前 `e(b)/e(V)` 对带省略项的模型拒绝读取。矩阵内部使用位置，没有条带及方程级索引。缺少 Mata、编程发布、完整结果保存及请求语义。 | [return 的 Description、Syntax][return] · [matrix 的 Syntax][matrix] · [U 20 Estimation and postestimation commands][u20] · [矩阵](../src/analysis/matrices.ts) · [返回值](../src/analysis/returned.ts) |
| 排序、快照和预测状态 | `sort, stable` 保留并列顺序，`gsort` 可升降序和设置缺失顺序。`restore` 可恢复工作数据。估计样本和工作数据有明确的后估计规则。 | **部分、差异**。浏览器采用稳定排序，`gsort` 并列的原生顺序可能不同。快照跨交互批次和失败保持，支持两个 restore 选项。数据重排、改估计变量或切换数据后，项目拒绝后估计快照重绑。原生 `predict` 通常能在同一模型上直接对当前可用观测或新数据执行。 | [sort 的 Options][sort] · [gsort 的 Options][gsort] · [U 20 的 Obtaining predictions][u20] · [排序操作](../src/analysis/operations.ts) · [sameEstimationData](../src/analysis/returned.ts) · [会话测试](../tests/unit/stata-phase2.test.ts) |
| do 与复现 ZIP | 原生 do 执行完整指令、文件命令、循环、错误处理、宏范围及版本设置。 | **部分、差异**。包保留分析初始 CSV 快照和选中的 DTA。按已执行成功步骤展开控制流，附源文件、工作表、范围、文件依赖和结果。空快照及若干特殊表头标签会拒绝输出，随机流、并列排序、DTA 特征和文件/模型状态仍能造成原生结果差异。输出 `version 16.0` 是重放参数，与运行时模拟版本不同。 | [do 的 Syntax、Remarks][do] · [version 的 Description][version] · [重放](../src/analysis/replay.ts) · [浏览器测试](../tests/e2e/archive.spec.ts) |
| 用户扩展与外部接口 | `program`、ado、Mata、JVM、Python 等用于编写新估计器与扩展。 | **未实现**。解释器的命令准入固定；没有任意宿主脚本运行、ado 安装或通用矩阵编程接口。浏览器文件边界独立于 Stata 的系统权限。属于产品边界，短期建议以明确拒绝为主。 | [program 的 Syntax][program] · [Mata Reference Manual 的概览][mata] · [解析器](../src/analysis/syntax.ts) · [块解析](../src/analysis/script.ts) |

## 三、数据变换、时序与描述统计

| 功能 | Stata 官方行为 | 项目现状、差异及验证 | 官方章节与源码 |
| --- | --- | --- | --- |
| `generate/replace/keep/drop/rename` | 根据样本限定变更数据，支持显式类型、数据类型提升和各命令的 varlist 模式。 | **部分**。支持常用表达式、显式类型、逐行替换、分组累计、变量删除与保留、单个和显式成组改名。通配符改名规则、`nopromote`、带声明键的修改及部分表达式不可用。默认 float 的单精度舍入属于正常行为。 | [generate 的 Syntax、Options][generate] · [U 11 Language syntax][u11] · [变换](../src/analysis/operations.ts) |
| `egen` | 聚合、行统计、分组、排名和许多缺失、字符串扩展。不同函数可接受不同前缀与选项。 | **部分**。实现 mean/total/min/max/count/median/sd、常用行统计、group/tag/rank。缺少分组标签、不同并列排行、字符串选项、其他函数和完整 by/if 组合。保留预先存在的行缺失及组序测试。 | [egen 的 Syntax、Functions][egen] · [egenValues](../src/analysis/operations.ts) · [数据操作测试](../tests/unit/stata-phase2.test.ts) |
| `destring/tostring/encode/decode/recode` | 转换、格式、替换、强制转换、值标签扩展与重编码有分别定义的选项。 | **部分**。基础自动转换、显式 f/e 文本格式、少量强制转换和值标签关联。已存在的字典不会在新类别上自动扩展。扩展缺失、小数点、百分号、recode 标签和更复杂列表未覆盖。 | [destring 的 Syntax、Options][destring] · [encode 的 Syntax、Options][encode] · [recode 的 Syntax][recode] · [转换](../src/analysis/operations.ts) · [重编码](../src/analysis/recode.ts) |
| `collapse/duplicates/reshape` | 按定义汇总、重复项检查与删除、宽长转换。`reshape` 可用多个键、字符串后缀、stub 变体及上一次设置逆变换。 | **部分、待验证**。一定范围的统计汇总、`cw`、基本重复项、常见宽长及相同会话逆变换可用。无权重、完整统计量、复杂 stub 或 DTA 持久化声明。工作簿 290 项往返验收通过。collapse 的所有原生类型提升和格式继承未充分验证。 | [collapse 的 Syntax、Options][collapse] · [duplicates 的 Syntax][duplicates] · [reshape 的 Syntax、Remarks and examples][reshape] · [汇总](../src/analysis/dataCommands.ts) · [reshape](../src/analysis/reshape.ts) |
| 声明时间轴及滞后族 | `tsset/xtset` 支持日历单位和 `delta()`。`tsset` 校验时间点符合指定周期，对每个面板单独检查。 | **部分、差异**。允许整数面板/时间、正整数 delta、L/F/D 单运算符和阶数。用键找精确偏移，跨缺口和面板产生缺失。**已确认**项目接受时间 1、2、5 的 `tsset t, delta(2)`，官方要求报错。`S.`、组合算符、日期单位和日期格式缺失。 | [tsset 的 Delta、Time-series operators][tsset] · [xt 手册的 xtset][xt] · [声明](../src/analysis/operations.ts) · [时间读取](../src/analysis/dataset.ts) |
| `describe/codebook/list/misstable` | 变量字典、统计摘要及缺失结构。`misstable` 可报告组合模式、不同类型的数值缺失等。 | **部分、待验证**。支持结构、基础 codebook、list 的有限选项和最多 1,000 条展示、`misstable summarize`。缺模式、完整 codebook 元数据和扩展缺失。codebook 输出未做原生逐列对照。 | [D 手册的 describe、codebook、list](https://www.stata.com/manuals/d.pdf) · [misstable 的 Syntax][misstable] · [统计分派](../src/analysis/statistics.ts) |
| `summarize/tabstat/xtsum` | 描述统计含分位数、格式、权重及保存结果。面板摘要用整体、组间和组内三种计算。 | **部分**。`summarize, detail`、有限 tabstat 统计和布局、`by/save/casewise/missing/nototal`、常规数值 `xtsum`。`tabstat` 支持一定返回矩阵和标签，其他权重、格式、collapse 后元数据、时间运算的组合有限。公开及独立测试支持当前样本规则。 | [summarize 的 Syntax、Stored results][summarize] · [tabstat 的 Options、Stored results][tabstat] · [xtsum 的 Methods and formulas][xtsum] · [一般统计](../src/analysis/statistics.ts) · [面板摘要](../src/analysis/panelDiagnostics.ts) |
| 频数、列联与 Pearson 相关 | `tabulate` 可做频数、列联、χ²、精确检验和协方差以外的多类关联统计。`pwcorr` 是成对 Pearson，含显著性、样本数及多重调整。 | **部分**。单/双向、行列百分比、Pearson χ² 和 2×2 Fisher，相关支持完整或成对样本。高阶 Fisher、权重、相关协方差、Bonferroni/Sidak 未实现。Fisher 单尾、常量与缺失相关矩阵的完整原生返回仍待核验。 | [tabulate oneway 的 Syntax][tabulate] · [R 手册的 tabulate twoway](https://www.stata.com/manuals/r.pdf) · [correlate 的 Options、Stored results][correlate] · [列联与相关](../src/analysis/statistics.ts) |
| t、秩和、方差分析与通用检验 | `ttest` 区分单、独立及配对，两组均值与配对差有不同的 `r()` 键。`ranksum` 有精确和近似。`anova/oneway` 面向不同的组间分析。 | **部分、差异**。有效样本、t/F 等代表数值已校验。配对分支将差值均值/SD 写入 `r(mu_1)/r(sd_1)`，原生这两个键属于第一变量，且项目缺 `r(mu_diff)` 等。`ranksum` 仅渐近，`anova` 单因素。本轮 `oneway, tabulate` 支持组汇总、F、Bartlett 和 `r(ANOVA)`。加权、多重比较、`robvar` 及广泛的比例/区间检验缺失。 | [ttest 的 Stored results][ttest] · [ranksum 的 Syntax][ranksum] · [anova 的 Syntax][anova] · [oneway 的 Methods and formulas][oneway] · [ttest](../src/analysis/statistics.ts) · [组检验](../src/analysis/groupTests.ts) |

## 四、识别、估计与后估计

| 功能 | Stata 官方行为 | 项目现状、差异及验证 | 官方章节与源码 |
| --- | --- | --- | --- |
| 因子展开与可估性 | 因子记法包括 `i.`、`c.`、基准、单级、括号组、`#`/`##`。模型及后估计标记空单元和省略系数。 | **部分、差异**。支持非负整数因子，样本最小值或 `ib#.` 为基准，基本交互和连续多项式。最多四项交互。若分类交互缺相应主效应，浏览器会拒绝，而 Stata 有其他编码方式。OLS 与 FE 会省略数值共线项，选择策略和方程条带仍有差异。特殊基准、因子嵌套、复杂缩写未匹配。 | [U 11 的 Factor variables][u11] · [regress 的 Syntax][regress] · [margins 的 estimability][margins] · [设计](../src/analysis/design.ts) · [秩判断](../src/analysis/linearAlgebra.ts) |
| OLS 与权重 | `regress` 支持默认或无截距、a/f/i/p 权重、普通、HC 与聚类等 VCE，具体组合受限。 | **部分、差异**。常规 OLS、a/fweight、HC1、单向聚类以及无权 HC2/HC3。i/pweight、多向及复杂 HC 修正缺失。对完全拟合、常量结局和无可估参数保守中止。常规和非普通 VCE 的独立完整矩阵回归已覆盖；不同权重与边界自由度组合仍未全覆盖。 | [regress 的 Options、Heteroskedasticity-robust and cluster–robust variance estimation][regress] · [估计](../src/analysis/models.ts) · [既有单元测试](../tests/unit/analysis.test.ts) · [第二阶段 HC2/3](../tests/unit/stata-phase2.test.ts) |
| 二元极大似然 | `logit/probit` 支持成熟优化选项、权重、VCE、分类变量和完美预测处理，logistic 还可直接报告比值比。 | **部分、差异**。基础 MLE、有限因子模型、模型 VCE、似然、概率和预测。完美预测时当前明确报错。Stata 的若干模式会报告完全确定的观测并重估缩减样本。缺权重、稳健／聚类、OR 展示和更广迭代选项。 | [logit 的 Completely determined observations、Stored results][logit] · [probit 的 Syntax][probit] · [二元模型](../src/analysis/models.ts) |
| IV 点估计 | `ivregress` 支持 2SLS、LIML、GMM 等，并区分内生、包含和排除工具。支持各自的权重、VCE 及后估计。 | **部分**。实现无权 2SLS，普通、稳健与单向渐近聚类，小样本仅普通/稳健。秩不足报错。没有 LIML/GMM、吸收、IV 权重和聚类 small。非普通因子和交互不在公开支持范围。 | [ivregress 的 Syntax、Options、Methods and formulas][iv] · [IV 估计](../src/analysis/models.ts) · [独立参考](../tests/stata/review_reference.py) |
| IV 第一阶段、结构残差与弱工具 | `estat firststage` 报告第一阶段 R²、调整与偏 R²、排除工具联合 F、多内生 Shea R²，按 VCE 与选项报告最小特征值和临界值。`predict, residuals` 无吸收时为实测 `y−Xβ̂`。 | **部分、待验证**。本轮实现同估计样本、普通/稳健/聚类第一阶段，`all/forcenonrobust`、多内生 Shea R²、最小特征值以及可索引统计矩阵。残差使用结构方程原始解释变量，支持估计样本限定。Stock–Yogo 临界值表和 `r(mineigcv)`、内生性／超识别／弱工具稳健检验、方程条带仍缺。公开住房例与 SciPy 对照已通过。 | [ivregress postestimation 的 predict、Options for estat firststage、Methods and formulas][ivpost] · [第一阶段](../src/analysis/ivFirstStage.ts) · [预测](../src/analysis/engine.ts) · [专项测试](../tests/unit/stata-audit.test.ts) |
| FE、RE 与吸收估计 | `xtreg, fe/re` 的 VCE、自由度与检验族不同。RE 在 GLS 转换后的回归上做 sandwich。`vce(robust)` 相当于按面板变量聚类。`areg` 用吸收变量计算相应自由度。 | **部分**。FE、RE、单维 areg；FE 的稳健及单向聚类，areg 的嵌套聚类；本轮 RE 聚类修正和渐近 z/Wald χ²。先做 RE 准去均值，再累计簇分数。要求面板嵌套，拒绝少于两簇及跨簇面板。RE 默认和聚类推断分开，保持点估计。`sa`、RE 秩亏、显式 `vce(conventional)`、FE 多维聚类以及 `be/pa/mle/cre/hdfe` 等未覆盖。 | [xtreg 的 RE Options、Stored results、Methods and formulas: xtreg, re][xtreg] · [robust 的 Methods and formulas][_robust] · [面板估计](../src/analysis/panelModels.ts) · [返回值](../src/analysis/returned.ts) |
| 面板检验与再预测 | `xttest0` 用 RE 残差检验面板成分。Hausman 有其他合格估计、协方差和选项。面板预测可区分固定部分、面板效应与误差。 | **部分**。传统 RE LM 及相同样本且差协方差正定的传统 FE/RE Hausman。已有不平衡面板、正 LM 与方差边界参考。Mundlak、`sigmamore/sigmaless`、广义/降秩 Hausman 及预测随机成分缺失。RE 稳健估计后不报告传统 LM。 | [xtreg postestimation 的 Syntax、predict 和 estat mundlak][xtpost] · [hausman 的 Options、Methods and formulas][hausman] · [面板检验](../src/analysis/panelDiagnostics.ts) |
| HAC、动态与时间序列模型 | `newey` 估计 Bartlett HAC，`force` 处理非等间隔的指定用法。官方另有 ARIMA、VAR、平稳性和长期关系工作流。 | **部分、未实现**。无权连续单序列中 `lag()` 的 Newey–West；有效样本有缺口或面板时拒绝。`force`、权重、自动带宽、动态面板、ARIMA/VAR、单位根、协整和预测区间时序工作流缺失。扩展之前先解决时间轴验证和日期语义。 | [newey 的 Syntax、Options、Methods and formulas][newey] · [arima 的 Syntax][arima] · [xtunitroot 的 Syntax][xtunitroot] · [估计](../src/analysis/models.ts) |
| 通用预测与估计样本 | `predict` 随估计器提供预测选项，许多选项可用于非估计观测。`e(sample)` 标记估计样本。 | **部分、差异**。受支持模型的 xb、部分 stdp，普通无权 OLS stdf、二元概率、OLS 和 IV 结构残差。样本外但数据未变的若干行能预测，重排或切换数据集后保守拒绝。权重型、面板分量、二元分类诊断和其他模型专属预测缺失。 | [U 20 的 Obtaining predictions、Estimation sample][u20] · [regress postestimation 的 predict][regpost] · [IV predict][ivpost] · [预测](../src/analysis/engine.ts) · [样本映射](../src/analysis/returned.ts) |
| 边际量、分类差分和交互导数 | `margins` 在估计样本对反事实预测求平均。因子相对基准离散变化，连续变量计算偏导，默认 Delta VCE。 `margins a#b` 可以枚举组合。 | **部分、待验证**。本轮在无权 regress/logit/probit 支持单/多分类边际量、分类组合、`dydx(varlist/*)` 与已观察水平的 `at()`。重构所有相应交互项，支持连续乘积和平方的链式导数及梯度。结果含 `r(b/V/Jacobian/table)` 的可索引数值。复杂可估性、空单元自动处理、if/in、`over/atmeans/asbalanced/post/predict/pwcompare`、弹性、非条件 VCE、矩阵条带和 marginsplot 未实现。公开例和有限差分已核验，完整返回键未对比原生。 | [margins 的 Examples 5、8、16、Stored results、Delta method][margins] · [margins contrast 的 Syntax][mcontrast] · [实现](../src/analysis/margins.ts) · [模型设计](../src/analysis/design.ts) |
| Wald、组合和诊断 | `test/testparm/lincom` 支持约束、参数族和线性组合，结果可引用。`estat` 提供模型特定的诊断和拟合指标。 | **部分**。有限等式或联合零假设、系数组合，以及 VIF、hettest、默认 RESET 和若干 IC。多重线性约束、降秩、正式 `testparm`、完全的 `coeflegend`、异方差多重检验、IM、额外 IC 与非默认预测诊断未支持。公开或独立测试覆盖相应默认路径。 | [test 的 Syntax、Methods and formulas][test] · [lincom 的 Syntax][lincom] · [regress postestimation 的 Syntax、Stored results][regpost] · [后估计](../src/analysis/engine.ts) · [诊断](../src/analysis/diagnostics.ts) |
| 模型管理与结果输出 | `estimates` 可管理命名模型、从磁盘加载及保存、并行比较和设置展示选项。`collect/table` 将结果组织成可格式化表格。 | **部分、未实现**。支持 store/restore/dir/drop/clear 和基本 table。缺估计文件、后估计条带、完整对照表、collect、dtable 与 etable 生态。资料库三线表是独立表格功能，不能执行 Stata 的结果集合命令。 | [estimates 的 Description、Syntax][estimates] · [table 的 Syntax][table] · [dtable 的 Syntax][dtable] · [会话模型表](../src/analysis/engine.ts) |

## 五、跨模型与专业领域

这些领域在官方文档具有独立的输入契约、样本状态或推断方法。按经济数据使用场景和前置条件评估，不宜根据命令数量决定实施顺序。

| 领域 | 官方行为与来源 | 项目现状与相关优先级 |
| --- | --- | --- |
| 重抽样与一般前缀推断 | 估计或自定义命令可用 `bootstrap`、`jackknife`、`permute`，可按簇、分层及存储重复结果。 [bootstrap 的 Syntax、Options、Methods][bootstrap] · [permute 的 Syntax、Options][permute] | **未实现**。缺稳定 RNG、完整样本标记和返回契约。P2，先为已有估计器建立可重放和再抽样接口。 [执行器](../src/analysis/engine.ts) · [种子](../src/analysis/expression.ts) |
| 复杂调查、插补与多层参数 | `svyset/svy` 建抽样设计与线性化或复制权重。`mi` 管理多重插补和合并。多层有独立混合模型及组结构。 [Survey 的 svyset、Variance estimation][svy] · [MI 的 Introduction、mi estimate][mi] · [Multilevel Mixed-effects Reference Manual][me] | **未实现**。OLS a/fweight、RE 和稳健簇标准误不能替代调查设计、插补或多层模型。P3，先明确产品需求及统计维护成本。 [OLS 权重](../src/analysis/models.ts) · [面板估计](../src/analysis/panelModels.ts) |
| 计数、非高斯模型与柔性估计 | `glm` 支持 family/link，另有 Poisson、负二项、分位数与其他回归。 [glm 的 Syntax、Methods][glm] · [poisson 的 Syntax][poisson] · [nbreg 的 Syntax][nbreg] · [qreg 的 Syntax][qreg] | **未实现**。现有 logit/probit 和 OLS 是分别实现的估计器。P2，只有在样本、权重和几类 VCE 返回约定稳定后适合扩展。 [估计器](../src/analysis/models.ts) |
| 政策评估、处理效应与时间事件 | 官方含 teffects、DID/异质 DID、事件与处理、因果估计和相应后估计。 [Causal Inference Reference Manual 的 Overview、Treatment-effects、Difference-in-differences][causal] | **未实现专用命令**。当前 OLS 或 FE 的交互仅拟合指定模型，产品没有专用平行趋势、错位处理、加权或多期效应检验。P2，经济研究相关性高，应先完成模型样本、聚类推断和依赖条件。 [模型](../src/analysis/models.ts) · [面板模型](../src/analysis/panelModels.ts) |
| 结构方程、贝叶斯、生存、空间 | 官方提供 SEM、贝叶斯、持续期及空间权重系统。 [SEM 手册的 Introduction][sem] · [Bayesian 的 Introduction][bayes] · [官方手册索引的 Survival Analysis、Spatial Autoregressive Models][manuals] | **未实现**。是不同的估计、数据声明及 diagnostics 体系。P3，保留评估，当前产品不以完整复刻为目标。 [命令边界](../src/analysis/syntax.ts) |
| Stata 作图和出版 | `graph/twoway` 有绘图语法和数据条件，估计及边际量可直接生成相关图。 [Graphics Reference Manual 的 graph 与 graph twoway][graphics] · [margins 的 Also see][margins] | **未实现 Stata 作图语法**。已有资料库图表与三线表以文件预览为入口，这是独立功能。P2 可评估复用预览图层来消费规范化模型结果。 [分析结果页面](../src/features/analysis/Analysis.tsx) · [命令边界](../src/analysis/syntax.ts) |

## 六、已确认的问题、依赖与开发顺序

| 排序 | 发现与影响 | 下一步建议和验收 |
| --- | --- | --- |
| P0 | `tsset t, delta(2)` 可接受相位不一致的整数。后续 `L./F./D.` 会在这类数据上悄悄给出另一套有效样本。 | 在声明阶段按面板核对同一余数类，保留缺口语义。用起始相位不同、负时间、非连续但合法、以及每组混用相位测试。修复应早于日期频率与动态估计。 [官方 Delta][tsset] · [声明](../src/analysis/operations.ts) |
| P0 | 配对 `ttest` 的显示统计量可正确，而 `r(mu_1)/r(sd_1)` 当前保存差值计算。`r(mu_2)/r(sd_2)/r(mu_diff)/r(sd_diff)` 缺失。下游脚本若复用这些键会得到错误含义。 | 让检验计算和返回对象使用同一份配对样本，分开原变量和差值矩统计。为各 `r()` 返回写独立测试，按相同方式检查非配对 t、分组汇总及诊断。 [官方 Stored results][ttest] · [ttest 返回分支](../src/analysis/statistics.ts) |
| P0 | DTA 与工作表的缺失、类型和日历表示没有统一契约。相同数据可能因文件来源出现不同变量类型或无法复现声明。 | 统一带类型缺失和日期刻度的模型，再扩展导入提示、运算、排序、DTA 和回放。先用跨文件样本数、合并键和日期断档测试约束迁移。 [U 12 的 Missing values][u12] · [Datetime 的 Overview][datetime] · [Data](../src/analysis/dataset.ts) |
| P0 | 观测重排后，模型返回值缺稳定的逐观测身份。保守拒绝可避免错误预测，但阻断标准 Stata 工作流。部分 e/r 矩阵也缺名称元数据。 | 把估计样本身份、可评价的当前数据和模型依赖分开，增加明确的样本外策略与具名结果契约。为排序、删行、扩展、改变量和新文件分别验收，再扩展预测和型别诊断。 [U 20 的 Estimation sample、Obtaining predictions][u20] · [sameEstimationData](../src/analysis/returned.ts) |
| P1 | 分类反事实已有导数和差分，遇省略项一律拒绝。缺通用可估条件、条带与协方差秩策略。 | 先实现可估性投影与模型项编号，再做 `testparm`、分类后估计、多重比较、`marginsplot` 和作用域更广的预测。 [margins 的 estimtolerance 与 emptycells][margins] · [设计](../src/analysis/design.ts) |
| P1 | IV 已有第一阶段强度指标。Stock–Yogo 临界值、弱工具稳健检验及识别诊断仍需可靠参考。RE/FE 也有小簇与当前正定条件的边界。 | 建立经典、稳健、聚类、恰好识别和弱识别的公开基准矩阵，再增临界值与弱工具专用推断。面板聚类的等价性用嵌套簇、单例组和不同尺度分别验证。 [IV 后估计的 Options、Technical notes][ivpost] · [面板估计](../src/analysis/panelModels.ts) |
| P1 | 复现 ZIP 只记录实际路径，随机流与原生不同，DTA 特征也未进入回放。 | 为估计样本、随机序列和元数据写可验证的重放分层。用可重放输入、逐阶段文件依赖和原生 Stata 对照，而非仅比对脚本文本。 [version 的 Description][version] · [set seed 的 Remarks][seed] · [重放](../src/analysis/replay.ts) |
| P2/P3 | 大量成熟 Stata 系统仍处在本项目范围外。 | 先扩经济研究常见的预测、IV、面板、DID 和推断，再按需求评估调查、插补和其他专业领域。每项先形成官方语义、独立算例和异常样本策略。 [官方手册索引][manuals] |

## 七、本轮验证与复现办法

| 修复 | 验证数据与证据 |
| --- | --- |
| RE 聚类 | 使用仓库的真实非平衡结构合成面板，独立 NumPy 计算参数、整块 VCE、标准误、z、p 和区间，以及 Wald χ²、两种方差成分和聚类数。核对常规 RE 的相同系数、不同 VCE。增加更高层嵌套簇、跨簇拒绝及存取估计恢复。 |
| IV residuals / firststage | 用完整印尼工作簿比较每条结构残差、经典/稳健/聚类第一阶段统计、多内生 Shea R² 与最小特征值。以公开住房数据复核 `hsngval` 的 Example 3，并以离散地区虚拟变量等价展开官方命令中的地区因子。 |
| margins | 全工作簿检查因子预测、显式基准、连续交互及完整 Delta VCE。合成数据验证分类组合和空单元拒绝。独立 SciPy 拟合二元模型，用有限差分校验 Logit/Probit 的偏导与雅可比。此外比对官方 `margex` Example 16 的平均离散变化和标准误。 |
| oneway | 用工作簿三组核对均值、SD、样本数、F、Bartlett、返回矩阵及原有活动模型。用官方苹果树的明示输入比对均方与检验量。 |

[专项单元](../tests/unit/stata-audit.test.ts) · [独立基准生成器](../tests/stata/audit_reference.py) · [基准 JSON](../tests/stata/fixtures/audit-reference.json) · [住房数据](https://www.stata-press.com/data/r19/hsng.dta) · [边际效应数据](https://www.stata-press.com/data/r19/margex.dta)

- 可用 `python tests/stata/audit_reference.py` 重新生成数值基准。专项测试默认可离线运行。测试针对独立方程和手册公开的有限精度数字，基准 JSON 只供验收。
- 可用 pandas 读取公开 DTA，以 `convert_categoricals=False` 保留数值编码，用 `float_format="%.17g"` 转成 CSV。住房数据须添加 `region2/region3/region4`，各列分别等于 `region==2/3/4` 的 0/1。设置 `EDA_STATA_HSNG` 和 `EDA_STATA_MARGEX` 运行两项公开示例。
- 两项已确认差异可用同一份 CSV 重现。列 t、x、y 的三行取 (1,4,2)、(2,9,6)、(5,12,11)。输入 tsset t, delta(2) 时应用接受了混合相位。输入 ttest x == y 后，应用返回 r(mu_1)=2 且没有 r(mu_2)，官方定义应分别为 25/3 和 19/3。原生 Stata 行为依据上述两份官方章节。历史首轮和第二阶段的参考输入与选项仍列在测试说明中。 [既有对照验证](../tests/stata/README.md)

| 验证 | 结果 |
| --- | --- |
| Vitest 完整运行，含公开样本、旧版参考输出和性能用例 | 95 通过，0 失败，0 跳过 |
| Chromium 对生产构建的端到端测试 | 23 通过，0 失败 |
| TypeScript 检查及生产构建 | 均通过 |
| 原生 Stata | 本轮未运行。公开输出和独立计算均已单独标明。 |

[manuals]: https://www.stata.com/features/documentation/
[u11]: https://www.stata.com/manuals/u11.pdf
[u12]: https://www.stata.com/manuals/u12.pdf
[u13]: https://www.stata.com/manuals/u13.pdf
[u20]: https://www.stata.com/manuals/u20.pdf
[iexcel]: https://www.stata.com/manuals/dimportexcel.pdf
[idelim]: https://www.stata.com/manuals/dimportdelimited.pdf
[dta]: https://www.stata.com/help.cgi?dta_118
[dsave]: https://www.stata.com/manuals/dsave.pdf
[duse]: https://www.stata.com/manuals/duse.pdf
[dappend]: https://www.stata.com/manuals/dappend.pdf
[dmerge]: https://www.stata.com/manuals/dmerge.pdf
[frames]: https://www.stata.com/manuals/dframes.pdf
[signature]: https://www.stata.com/manuals/ddatasignature.pdf
[generate]: https://www.stata.com/manuals/dgenerate.pdf
[datetime]: https://www.stata.com/manuals/ddatetime.pdf
[format]: https://www.stata.com/manuals/dformat.pdf
[labels]: https://www.stata.com/manuals/dlabel.pdf
[order]: https://www.stata.com/manuals/dorder.pdf
[isid]: https://www.stata.com/manuals/disid.pdf
[by]: https://www.stata.com/manuals/dby.pdf
[fn]: https://www.stata.com/manuals/fn.pdf
[seed]: https://www.stata.com/manuals/rsetseed.pdf
[do]: https://www.stata.com/manuals/rdo.pdf
[foreach]: https://www.stata.com/manuals/pforeach.pdf
[forvalues]: https://www.stata.com/manuals/pforvalues.pdf
[pmacro]: https://www.stata.com/manuals/pmacro.pdf
[capture]: https://www.stata.com/manuals/pcapture.pdf
[program]: https://www.stata.com/manuals/pprogram.pdf
[return]: https://www.stata.com/manuals/preturn.pdf
[matrix]: https://www.stata.com/manuals/pmatrix.pdf
[mata]: https://www.stata.com/manuals/m.pdf
[sort]: https://www.stata.com/manuals/dsort.pdf
[gsort]: https://www.stata.com/manuals/dgsort.pdf
[version]: https://www.stata.com/manuals/pversion.pdf
[egen]: https://www.stata.com/manuals/degen.pdf
[destring]: https://www.stata.com/manuals/ddestring.pdf
[encode]: https://www.stata.com/manuals/dencode.pdf
[recode]: https://www.stata.com/manuals/drecode.pdf
[collapse]: https://www.stata.com/manuals/dcollapse.pdf
[duplicates]: https://www.stata.com/manuals/dduplicates.pdf
[reshape]: https://www.stata.com/manuals/dreshape.pdf
[tsset]: https://www.stata.com/manuals/tstsset.pdf
[xt]: https://www.stata.com/manuals/xt.pdf
[misstable]: https://www.stata.com/manuals/rmisstable.pdf
[summarize]: https://www.stata.com/manuals/rsummarize.pdf
[tabstat]: https://www.stata.com/manuals/rtabstat.pdf
[xtsum]: https://www.stata.com/manuals/xtxtsum.pdf
[tabulate]: https://www.stata.com/manuals/rtabulateoneway.pdf
[correlate]: https://www.stata.com/manuals/rcorrelate.pdf
[ttest]: https://www.stata.com/manuals/rttest.pdf
[ranksum]: https://www.stata.com/manuals/rranksum.pdf
[anova]: https://www.stata.com/manuals/ranova.pdf
[oneway]: https://www.stata.com/manuals/roneway.pdf
[regress]: https://www.stata.com/manuals/rregress.pdf
[regpost]: https://www.stata.com/manuals/rregresspostestimation.pdf
[logit]: https://www.stata.com/manuals/rlogit.pdf
[probit]: https://www.stata.com/manuals/rprobit.pdf
[iv]: https://www.stata.com/manuals/rivregress.pdf
[ivpost]: https://www.stata.com/manuals/rivregresspostestimation.pdf
[xtreg]: https://www.stata.com/manuals/xtxtreg.pdf
[xtpost]: https://www.stata.com/manuals/xtxtregpostestimation.pdf
[_robust]: https://www.stata.com/manuals/p_robust.pdf
[hausman]: https://www.stata.com/manuals/rhausman.pdf
[newey]: https://www.stata.com/manuals/tsnewey.pdf
[arima]: https://www.stata.com/manuals/tsarima.pdf
[xtunitroot]: https://www.stata.com/manuals/xtxtunitroot.pdf
[margins]: https://www.stata.com/manuals/rmargins.pdf
[mcontrast]: https://www.stata.com/manuals/rmarginscontrast.pdf
[test]: https://www.stata.com/manuals/rtest.pdf
[lincom]: https://www.stata.com/manuals/rlincom.pdf
[estimates]: https://www.stata.com/manuals/restimates.pdf
[table]: https://www.stata.com/manuals/rtable.pdf
[dtable]: https://www.stata.com/manuals/rdtable.pdf
[bootstrap]: https://www.stata.com/manuals/rbootstrap.pdf
[permute]: https://www.stata.com/manuals/rpermute.pdf
[svy]: https://www.stata.com/manuals/svy.pdf
[mi]: https://www.stata.com/manuals/mi.pdf
[me]: https://www.stata.com/manuals/me.pdf
[glm]: https://www.stata.com/manuals/rglm.pdf
[poisson]: https://www.stata.com/manuals/rpoisson.pdf
[nbreg]: https://www.stata.com/manuals/rnbreg.pdf
[qreg]: https://www.stata.com/manuals/rqreg.pdf
[causal]: https://www.stata.com/manuals/causal.pdf
[sem]: https://www.stata.com/manuals/sem.pdf
[bayes]: https://www.stata.com/manuals/bayes.pdf
[graphics]: https://www.stata.com/manuals/g.pdf
