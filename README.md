# 经济数据资料库 / Economic Data Archive

面向桌面 Chrome / Edge 的本地优先静态网站，用于浏览经济数据文件、编辑资料元数据、预览图表以及清洗 Excel / CSV。

## 开发资料

- [项目需求与开发规范](PROJECT_SPEC.md)
- [Codex 开发提示词](CODEX_PROMPT.txt)
- 最终 UI 参考图：资料库与数据清洗页面（待上传至 `design/`）。

## 技术路线

React + TypeScript + Vite；File System Access API；JSON 元数据；IndexedDB；SheetJS CE、Papa Parse、ECharts。

## 当前状态

需求与开发计划已确定，应用尚未实现。请 Codex 按规范的四个阶段连续开发并验证。云端测试不能替代 Windows 浏览器真实目录授权与写入验收。不得上传用户真实数据。
