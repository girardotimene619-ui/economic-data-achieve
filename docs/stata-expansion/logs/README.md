# 验收记录

- baseline/ 为仓库 main 初次生产执行，final/ 为最终同一构建的 12 批原始执行。每批日志包括原编号命令、界面回复、Worker 结构化返回和探针。两组 DTA 是实际浏览器下载的产物。
- browser-final.txt、browser-regression.txt、unit.txt 分别保留最终编号执行、既有浏览器回归、完整单元测试终端输出。
- build-sha256.txt 记录用于最终编号验收的生产入口与分析 Worker 指纹。对照 JSON 保留原始 gzip 及 DTA 的指纹。
- 测试使用附件内确定的夹具。数据差异、基线覆盖和复现边界见[总报告](../../STATA_TEST_DEFECTS.md)。
