# 本轮 Stata 兼容性扩展

基线为 GitHub main 的 `a866d84c30734b900511f117adb342d84b7c1bfe`。最终用固定生产构建在 Chromium 中经资料库、数据分析和 Worker 执行 T001–T240。240 项独立核对通过，其中四项验证正确拒绝，T140 同时检查原语法拒绝与官方语法通过。本轮未运行原生 Stata。验收覆盖所列命令与选项组合，其他路径见剩余清单。[逐项结果](STATA_TEST_DEFECTS.md) · [剩余清单](STATA_REMAINING_COMPATIBILITY.md)

| 批次 | 已通过的路径 | 依赖和证据 |
| --- | --- | --- |
| 01 · T001–020 | tsset/xtset 整数 delta、各组独立相位、精确断档、L/F/D/S 与 LD、YMD 数字日期、mdy/ym/yq/dofm/mofd/qofd、默认 %td。 | 用时间键和 UTC 起点独立计算。支持默认 %tm/%tq，验收图中的 T020 检查 %td。[时间索引](../src/analysis/dataset.ts) · [日历](../src/analysis/calendar.ts) |
| 02 · T021–040 | . 与 .a–.z 分离，排序、表达式、比较、缺失统计、DTA 118 编解码，以及所测普通和 Unicode 字符串函数。 | pandas 独立解码 DTA。附加单元覆盖 byte/int/long/float/double 的编码和文本 .a。[DTA](../src/analysis/dta.ts) · [表达式](../src/analysis/expression.ts) |
| 03 · T041–060 | use, clear 的选列/if、isid using、merge update/replace/assert、keep 状态、append 多个 using、keep()/generate()。支持数据集和复制标签、带值标签的 recode、order/rename，以及分组 median/tag。 | 检查数据矩阵、元数据和 DTA 文件。assert 失败按 Stata r(9) 留下合并数据，此状态会阻止导出不完整的 do。[文件层](../src/analysis/dataFiles.ts) · [标签](../src/analysis/dataCommands.ts) |
| 04 · T061–080 | 配对 t 检验成对样本统计和 r()，oneway Bonferroni，prtest、两变量 Spearman/Kendall、signed rank、Fisher 2×2、covariance 及 pwcorr 多重概率调整。 | Kendall 使用官方连续性校正。signed rank 样本不超过 200 时附精确概率，计入 Pratt 零差秩规则。[检验](../src/analysis/rankAndProportion.ts) · [统计](../src/analysis/statistics.ts) |
| 05 · T081–100 | HC2/HC3、pweight 稳健 OLS、level()、具名与含省略项的 e(b)/e(V)、多项等式 Wald、testparm i.、OLS 重排和样本外预测。 | 核对全方差矩阵、标准误、区间、自由度、拟合量和重复协变量观测的真实样本身份。[模型](../src/analysis/models.ts) · [数据绑定](../src/analysis/returned.ts) |
| 06 · T101–120 | logit/probit 的稳健、单簇、常规 fweight；logistic 与 OR；分类阈值、pr/xb。margins 的连续 AME、atmeans、at 区间、over、predict(xb)。 | 独立最大似然方程和信息矩阵。二元类模型概率按校验样本，OR 只改变展示尺度。[模型](../src/analysis/models.ts) · [诊断](../src/analysis/diagnostics.ts) |
| 07 · T121–140 | 无权三水平因子与交互、平方项、if/over、dydx、配对比较、post 和单轴 marginsplot。 | 对平均预测与导数独立计算 Delta 方差，核对 e(V)、实际网页中的 3 个图点和 CI。T140 校正语法的依据见缺陷报告。[边际效应](../src/analysis/margins.ts) |
| 08 · T141–160 | 2SLS 第一阶段及 all/forcenonrobust、第一阶段系数、结构残差、经典 Sargan/Basmann、Durbin/Wu–Hausman、small/cluster。 | 独立投影与得分矩阵。恰好识别明确拒绝 overid。稳健内生性、超识别与 Stock–Yogo 临界表仍未实现。[IV 后估计](../src/analysis/ivFirstStage.ts) |
| 09 · T161–180 | RE conventional、嵌套聚类及非平衡面板，FE/RE 的 u、ue、e 与 xbu，组均值 BE 及嵌套 areg。 | 检查 Swamy–Arora 变换、簇分数、同组预测和保留旧模型的跨簇拒绝。[面板](../src/analysis/panelModels.ts) |
| 10 · T181–200 | Poisson 计数、IRR、offset/exposure、xb/n/ir 和拟合优度。GLM 的 Gaussian identity、Poisson log、Bernoulli logit、离散族稳健/单簇及 mu/pearson/deviance。 | 单独求解似然和得分矩阵。Gaussian 尺度采用 Pearson/残差 df，离散族尺度为 1。[GLM](../src/analysis/glm.ts) |
| 11 · T201–220 | numlist、word、unab、foreach of numlist、矩阵求逆/迹/行列式、行列名、小型 rclass/args、局部作用域及 do 参数。 | 正定矩阵才允许 invsym；rclass 复现保留原生定义和调用，导入 do 的执行步骤在安全范围内展平。[脚本](../src/analysis/script.ts) · [矩阵](../src/analysis/matrices.ts) |
| 12 · T221–240 | ADF 三种受支持设定、Fuller 临界值和适用时的 MacKinnon 概率。VAR 与 dfk、方程预测、稳定性及 Granger。小型 OLS jackknife 和 bootstrap。 | 自由度、时间对齐、特征值、Wald、所有重复样本及随机种子同流一致性均有独立验算。ADF 临界值限定 25–250 个有效观测。[时间模型](../src/analysis/timeModels.ts) · [重抽样](../src/analysis/resampling.ts) |

## 整体验证

- 生产网页编号验收 240 项通过，失败、阻塞、未运行均为 0。Playwright 的 12 个批次用例约 1.7 分钟，随后独立比较。最初的生产基线也实际提交了全部 240 项，另有 P0 与全量中间复跑。[浏览器日志](stata-expansion/logs/browser-final.txt) · [最终对照](stata-expansion/final.json) · [基线对照](stata-expansion/baseline.json)
- 单元测试 9 个文件、101 项通过，失败与跳过为 0，含既有完整工作簿和公开参考输入。原有生产 Chromium 端到端回归 23 项通过，失败与跳过为 0。TypeScript 检查、Vite 生产构建和差异空白检查通过。[单元日志](stata-expansion/logs/unit.txt) · [原有端到端日志](stata-expansion/logs/browser-regression.txt) · [构建指纹](stata-expansion/logs/build-sha256.txt)
- 测试使用 Node 24.22.3、Chromium 156、Playwright 1.65.2、Python 3.12、NumPy 2.3.5、SciPy 1.17.0 和 pandas 2.2.3。编号执行的生产站在 Chromium 的 `http://localhost:4174` 由 Vite preview 提供，无需远程统计服务。该记录不代表对任何独立公网站点的部署验证。[可执行步骤](../tests/stata/expansion/README.md)

## 复现边界

新导出的 do 声明 `version 19.0`。ZIP 含初始 CSV、会话导入的 DTA、成功命令与文本结果，可用本地数据目录执行。未成功的命令留在历史。若失败已经部分改变状态，系统提示无法输出可靠脚本。重抽样和 `runiform()` 使用浏览器自己的 RNG，原生 Stata 调用可复现分析步骤，抽样索引和随机数序列可能不同。DTA 118 仍未写入时间/reshape characteristics，并列 gsort 的顺序可能不同。无原生 Stata 运行记录。[复现源码](../src/analysis/replay.ts) · [兼容边界](STATA_REMAINING_COMPATIBILITY.md)
