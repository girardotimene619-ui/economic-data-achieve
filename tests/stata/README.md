# Stata 对照验证

## 已运行的基准

- `auto-regress.csv` 取自 Stata Press 的 1978 汽车数据。测试比较 regress 手册示例 1 和 5 的 OLS 和 HC1 输出，按手册显示的末位精度取半单位区间。[regress 手册](https://www.stata.com/manuals/rregress.pdf) · [数据](https://www.stata-press.com/data/r18/auto.dta)
- `auto-areg.csv` 取自 `auto2`。测试比较 areg 示例 1 的系数、标准误、模型 F、自由度、R² 和调整 R²。[areg 手册](https://www.stata.com/manuals/rareg.pdf) · [数据](https://www.stata-press.com/data/r19/auto2.dta)
- regress 示例 6 的聚类标准误、固定效应和随机效应使用官方 `regsmpl` 输出对照，涵盖 28,101 条入样观测与 4,699 个非平衡面板。[regress 手册](https://www.stata.com/manuals/rregress.pdf) · [数据](https://www.stata-press.com/data/r19/regsmpl.dta)
- `expected-numpy.json` 由 `reference_numpy.py` 用公开公式独立生成。覆盖缺失值、聚类、分析权重、频数权重、分类交互、OLS、logit、probit 和 2SLS。逐项比较样本量、系数、完整协方差、标准误、自由度、检验统计量、p 值、置信区间和 R²。单元测试采用绝对误差 `3e-8` 加相对误差 `2e-7`，计数及自由度精确比较。
- ttest 手册示例 2 对照等方差和 Welch 两样本检验的自由度、p 值与置信区间。[ttest 手册](https://www.stata.com/manuals/rttest.pdf)
- 单元测试也覆盖完全共线、样本不足、非法选项、失败命令回滚、面板滞后、重塑和变量变换。Chromium 测试运行真实静态构建，验证工作表、F5、结果追加、导出和源文件字节保护。

常规 `npm test` 可离线执行。重做 `regsmpl` 对照时，把上面的文件转成 CSV，保留 `idcode,ln_wage,age,tenure`，并将文件路径设为 `EDA_STATA_REGSMPL`。Pandas 导出建议使用 `float_format="%.17g"`。

## 运行原生 Stata 对照

在项目根目录使用 Stata 16 或更新版本执行。命令行程序名可替换为本机的 `stata-se` 或 `stata-mp`。使用桌面版时可在 Stata 命令窗口执行 `do tests/stata/compare.do`。

```sh
EDA_STATA_ACTUAL=tests/stata/actual-app.json npm test
stata -b do tests/stata/compare.do
python tests/stata/compare.py
```

PowerShell 可先执行 `$env:EDA_STATA_ACTUAL = "tests/stata/actual-app.json"`，再执行 `npm test`。`example.do` 可独立运行。

开发环境未安装原生 Stata。上述公开基准和独立参考已核对，仍需在 Stata 中实跑复现脚本和专用对照。
