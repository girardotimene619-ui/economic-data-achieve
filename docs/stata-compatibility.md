# 数据分析的 Stata 兼容范围

计算在浏览器 Web Worker 内完成。线性模型使用 ml-matrix 的 SVD，尾概率使用 stdlib 数学函数，正态分布使用 jStat。分析复用 Excel／CSV 读取器，按所选工作表和范围创建内存数据集。可解析为十进制数的整列载入为 `double`，其他列作为字符串。Excel 日期由共享解析器给出 ISO 日期字符串。应用按表头生成唯一的 ASCII Stata 变量名，并保存原表头标签。

## 命令与选项

| 功能 | 已支持的 Stata 命令和范围 |
| --- | --- |
| 检查数据 | `describe [, short]`、`codebook [, compact]`、`list [varlist] [if] [in] [, noobs nolabel]`、`count [if] [in]`、`misstable summarize [varlist] [, all]`。页面及 TXT 最多显示 1,000 条 `list` 观测，脚本保留完整原生命令。 |
| 修改工作数据 | `generate [type] newvar = expression`、`replace var = expression`、`rename old new`、`drop`、`keep`。默认生成 `float`；存储越界或需要自动提升类型时会报错。 |
| 分组运算 | `by`、`bysort` 用于检查、统计和生成命令的支持子集；`egen` 支持 `mean()`、`total()`、`count()`、`min()`、`max()`、`median()`、`sd()` 和 `by()`。 |
| 整理数据 | `sort [, stable]`、`gsort`（排序键唯一）、`reshape long`、`reshape wide`，附 `i(idvars) j(time) [string]`。支持规范的非负整数或明确声明的字符串后缀。 |
| 类型转换 | `destring` 支持 `replace`、`generate()`、`ignore()`；`tostring` 支持可逆的普通整数和 `replace`／`generate()`；`encode`、`decode` 支持 `generate()` 和在会话中创建的值标签。 |
| 描述性统计 | `summarize [, detail]`、`tabstat` 的 `statistics()` 和 `columns()`。支持均值、标准差、方差、总和、样本量、最小／最大值、中位数、极差、均值标准误及常用百分位。 |
| 频数和相关性 | 单向或双向 `tabulate`，支持 `missing`、`nolabel`，双向另支持 `row`、`column`、`cell`、`chi2`、`nofreq`；`correlate` 使用共同完整样本，`pwcorr` 支持 `sig`、`obs` 和 `listwise`／`casewise`。 |
| 假设检验 | `ttest` 的单样本、配对、独立两样本，支持 `by()`、`unpaired`、`unequal`、`welch` 和 `level()`。 |
| 线性回归 | `regress` 支持 OLS、`vce(robust)`、`vce(cluster varname)`、`aweight`／`fweight`、`noconstant` 和 `level()`。可使用原生因子交互写 DID 或用时间虚拟变量写双向固定效应。 |
| 二元选择与工具变量 | `logit`、`probit` 的默认极大似然及常规协方差；`ivregress 2sls` 支持普通数值变量及默认非小样本协方差；均支持 `level()`。 |
| 面板／时间声明 | `xtset`、`tsset`、`delta(#)` 和 `clear`。支持 `L.`、`F.`、`D.` 和单运算符阶数。索引要求为无缺失整数，按非平衡面板的实际期距计算。 |
| 固定与随机效应 | `areg ..., absorb(one_id)`、`xtreg ..., fe`、`xtreg ..., re` 和 `level()`。采用传统非聚类 VCE。随机效应在非平衡面板上使用 Stata 默认的调和均值方差组件。 |
| 后处理 | `estat vif`、`estat hettest` 的默认无权 OLS 诊断；`predict` 默认拟合值或二元概率，以及普通线性回归残差；`test` 的单系数限制、两系数等式或多个系数联合为零；`lincom` 的线性组合；`margins` 对无权 `regress`、`logit`、`probit` 的平均预测和普通连续项 `dydx()`。 |
| 会话 | `estimates store`、`estimates restore`、`estimates table`（`se`、`p` 或 `t` 及常用 `stats()`）、`set seed`（记入脚本）、字面量 `local`／`global` 和原生宏引用。 |

支持命令缩写、`if`／`in` 样本限定、算术和逻辑、`missing()`、`inlist()`、常见数学函数、`i.`／`c.` 和部分高阶 `#`／`##` 交互。分类交互须包含主效应，或使用 `##` 自动展开。分类变量默认使用样本中最小的有效类别作为基准。完全共线、吸收后不可识别、样本不足和分离等情形会报错。秩不足的模型须修改变量列表后重新估计。

暂未支持跨文件 `merge`、`append`、Stata 原生数据格式、扩展缺失值、通用 `r()`／`e()` 表达式、随机数函数、编程循环、扩展宏、自定义基准类别、多重聚类、面板模型稳健或聚类推断及未列出的选项。

## 数值与复现

- 回归使用完整案例，默认拟合截距。频数权重按观测重复解释，分析权重在有效样本内归一化。稳健 OLS 使用 HC1，聚类 OLS 聚合组内得分并使用有限样本修正，聚类推断自由度取聚类数减一。固定效应模型扣除吸收组占用的自由度。
- 分析变换只修改内存数据。失败命令留在历史中，复现脚本执行成功命令。脚本以原生 `sort, stable` 复现平局行序，以稳定排序加 `by` 复现 `bysort`。
- `.do` 使用可配置的 `data_root`，通过复现包中的 `analysis-input.csv` 重建初始数据，以保留 Excel／CSV 在浏览器中的类型、行范围、变量名和标签。源路径相对于用户授权的目录。
- 含引号、宏符号、控制字符的变量标签及完全空的初始样本目前无法生成已核对的复现脚本。界面会报告原因，TXT 仍可导出。

公开基准和精度容限见[测试说明](../tests/stata/README.md)。
