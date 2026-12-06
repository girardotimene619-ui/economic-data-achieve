# Stata 扩展浏览器验收

编号与原始预期在 manifest.json 中，批次与需求附件一致。fixtures/ 存放原始 CSV、由对应 CSV 通过 pandas 写出的 DTA 118 和 do 参数用例。Playwright 在生产构建中走资料库文件树、分析文件导入、命令输入、F5 执行和 DTA 下载。测试通过浏览器 OPFS 提供本地目录句柄，同时记录实际页面输出与 Worker 回复。

从仓库根目录执行。若使用 Playwright 默认 Chromium，可省略 ECONOMIC_CHROMIUM。

```sh
npm ci
npm run build
python -m pip install -r tests/stata/expansion/requirements.txt
ECONOMIC_CHROMIUM=/usr/bin/chromium EDA_EXPANSION_LOG=/tmp/eda-expansion-final \
  npx playwright test -c tests/stata/expansion/playwright.config.ts
python tests/stata/expansion/compare.py /tmp/eda-expansion-final \
  --json /tmp/eda-expansion-status.json --assert-all
```

`--grep 'batch 09$'` 可单独复跑一个浏览器批次。完整比较要求 T001–T240 各出现一次。12 个 Playwright 用例检查执行和取证，独立比较器判断编号是否通过。比较器也可直接读取提交的 `docs/stata-expansion/logs/final`。

reference.py 独立生成参考值。NumPy 与 SciPy 分别计算估计、概率及相关统计，pandas 独立解码 DTA。bootstrap 比较器按网站记录的每次抽样索引重新拟合，核对重复估计、失败数及样本标准差，再验证同种子逐次一致、不同种子有差异。常规对照取绝对误差 2e−9 和相对误差 2e−7 中的较大值。MacKinnon 小概率取绝对误差 1e−18 和相对误差 2e−7，确保能区分零值。

T001、T046、T158、T164 为预期拒绝。T140 原附件把 `if` 放在选项之后，先原样提交，再以 `margins if x>=0, dydx(x)` 核对。该项通过同时要求标准语法给出正确结果、原语法被拒绝。[Stata margins Syntax](https://www.stata.com/manuals/rmargins.pdf#page=4)

本轮未运行原生 Stata。网页结果由独立计算、公开参考及官方行为定义验收。[完整结果](../../../docs/STATA_TEST_DEFECTS.md)
