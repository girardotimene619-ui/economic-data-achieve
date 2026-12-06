# Stata 兼容性剩余功能清单

G01–G38 沿用本轮输入台账。P 表示部分兼容，U 表示尚未实现，D 表示已知行为差异，V 表示仍有实质路径待验证。P0 优先处理可能改变数值或会话状态的行为，P1 为常用分析功能，P2 由后续产品需求决定。编号仅证明覆盖的语法、数据和结果。本轮采用 Stata 19 官方定义、独立计算和生产网页验证。[本轮验收](STATA_TEST_DEFECTS.md) · [实际支持范围](STATA_EXPANSION_COMPLETED.md)

| ID | 状态 · 优先级 | 本轮确认及编号 | 剩余范围或依赖 | 官方来源 |
| --- | --- | --- | --- | --- |
| G01 | P/D · P1 | 复用本地 CSV、XLSX 导入 UI | 命令式导入、参数化数据范围、编码、存储覆盖和完整 Unicode 变量名规范 | [手册](https://www.stata.com/manuals/dimportdelimited.pdf) |
| G02 | P/V · P1 | DTA 118 数据集标签与扩展缺失往返 T030–031、T057–058 | MSF 独立夹具、strL、Unicode 变量名、旧版/119、characteristics 与 saveold | [手册](https://www.stata.com/manuals/dsave.pdf) |
| G03 | P · P1 | use 变量投影及观测条件 T041–042 | 完整选项组合及原生文件路径。浏览器保留会话文件权限边界 | [手册](https://www.stata.com/manuals/duse.pdf) |
| G04 | P · P1 | 多 using、keep()、merge update/replace/assert 与匹配状态 T044–049 | m:m、按观测顺序合并、nolabel/nonotes 及完整元数据继承 | [手册](https://www.stata.com/manuals/dmerge.pdf) |
| G05 | U · P2 | 工作数据与 preserve/restore | frames、frlink/frget、datasignature 和多个常驻数据集 | [手册](https://www.stata.com/manuals/dframes.pdf) |
| G06 | P/V · P0 | 缺失比较、排序、算术、统计剔除和 DTA 数据列 T021–031 | 扩展缺失值标签，所有带 missing 的分类统计和类型转换组合验证 | [手册](https://www.stata.com/manuals/u12.pdf) |
| G07 | P · P1 | 日期整数刻度、数值 YMD、默认 %td/%tm/%tq T011–020 | 完整掩码、时分秒/周、自定义格式、自动类型提升及 nopromote | [手册](https://www.stata.com/manuals/ddatetime.pdf) |
| G08 | P · P1 | 数据集标签、label copy、isid using、recode 标签 T043、T050–058 | label save、复杂元数据传递、字符串键和更多顺序选项 | [手册](https://www.stata.com/manuals/dlabel.pdf) |
| G09 | P · P1 | 所测因子基准与联合检验 T090–092 | 完整缩写、复杂因子、分组和 if/in/权重组合 | [手册](https://www.stata.com/manuals/u11.pdf) |
| G10 | P/D · P1 | 字符串、Unicode、日期及 word，浏览器随机流可复现 T011–020、T032–040、T237–240 | 完整函数集合、原生 RNG、set rng、rnormal 与任意随机状态导入 | [手册](https://www.stata.com/manuals/fn.pdf) |
| G11 | P/D · P1 | 小型 rclass、args、数字列表、unab、do 参数 T201–220 | 用户 ado、复合引号、#delimit、完整宏和错误码、foreach newlist | [手册](https://www.stata.com/manuals/pprogram.pdf) |
| G12 | P · P1 | 名称索引、共线零行列、正定 invsym、矩阵函数 T085–095、T209–215 | 奇异/不定 invsym、完整因子/方程条带、一般 ereturn 与 Mata | [手册](https://www.stata.com/manuals/pmatrix.pdf) |
| G13 | P · P0 | OLS 身份重排、e(sample)、样本外预测 T096–100 | 删行、换源、修改模型变量、其他模型重排后的绑定与并列顺序 | [手册](https://www.stata.com/manuals/rregresspostestimation.pdf) |
| G14 | P/D · P0 | ZIP/原生 do、19.0 版本声明、程序作用域、扩展缺失与会话文件 | RNG、并列排序、DTA characteristics、空源及特殊表头。改变数据的失败命令会阻止生成不完整脚本 | [手册](https://www.stata.com/manuals/pversion.pdf) |
| G15 | U · P2 | 本地解析和统计执行 | Mata、宿主调用及第三方 ado 按权限和依赖模型另行评估 | [手册](https://www.stata.com/manuals/m.pdf) |
| G16 | P · P1 | 扩展缺失和所测 median/tag T021–029、T059–060 | 通配符改名、存储提升、更多 egen 字符串及标签行为 | [手册](https://www.stata.com/manuals/degen.pdf) |
| G17 | P · P1 | recode 标签及数值字符串转换 T032–040、T054 | 更多 destring/tostring 模式、encode 自动扩展标签、原生分隔符和百分比 | [手册](https://www.stata.com/manuals/ddestring.pdf) |
| G18 | P/V · P1 | 保留既有 collapse、duplicates、reshape 回归 | 其余权重/统计量、复杂 stub、存储与标签继承及跨 DTA reshape | [手册](https://www.stata.com/manuals/dreshape.pdf) |
| G19 | P · P0 | 混合 delta 相位、面板独立相位、断档及组合算符 T001–010 | 日期单位、频率修饰、变量列表算符展开、带缺失索引与较高阶算符 | [手册](https://www.stata.com/manuals/tstsset.pdf) |
| G20 | P/V · P1 | 普通与扩展缺失分别计数 | 更多缺失模式、权重、统计格式、矩阵命名及 collapse 类型语义 | [手册](https://www.stata.com/manuals/rmisstable.pdf) |
| G21 | P · P1 | covariance、多重调整、2×2 Fisher 与列百分比 T075–079 | R×C exact、权重、更多关联检验及常量/缺失组合 | [手册](https://www.stata.com/manuals/rcorrelate.pdf) |
| G22 | P · P0 | 配对均值、标准差、差值、SE、自由度、CI 和 p 值 T061–067 | 独立两样本额外 combined 返回量及更多边界 | [手册](https://www.stata.com/manuals/rttest.pdf) |
| G23 | P · P1 | oneway Bonferroni、prtest、两变量 Spearman/Kendall、signed rank T068–074、T080 | ranksum exact、多因素 ANOVA、robvar 及全部调整选项。精确符号秩浏览器最多 200 对 | [手册](https://www.stata.com/manuals/rspearman.pdf) |
| G24 | P/D · P0 | 因子基准、共线省略与三水平交互 T091–095、T121–138 | 完整条带语法、特殊基准、空单元可估性、近共线阈值 | [手册](https://www.stata.com/manuals/u11.pdf) |
| G25 | P · P1 | 无权 HC2/HC3 与 pweight 稳健 OLS T081–084 | iweight、多向聚类、加权/聚类 HC2/HC3、Hansen/dfadjust 和完全拟合语义 | [手册](https://www.stata.com/manuals/rregress.pdf) |
| G26 | P · P1 | 无权稳健/聚类、常规 fweight、OR、分类诊断 T101–114 | 其他权重、权重与稳健联合、完美预测的样本缩减和优化选项 | [手册](https://www.stata.com/manuals/rlogit.pdf) |
| G27 | P · P1 | 单簇 2SLS small T150–157 | LIML/GMM、权重、吸收、多维聚类和高级因子 | [手册](https://www.stata.com/manuals/rivregress.pdf) |
| G28 | P · P1 | 第一阶段与结构预测、经典内生性及超识别 T141–160 | Stock–Yogo 临界值、稳健 endogenous/overid、弱工具推断 | [手册](https://www.stata.com/manuals/rivregresspostestimation.pdf) |
| G29 | P · P1 | conventional、单簇 RE、BE、嵌套 areg 和非平衡 RE T161–165、T177–180 | 秩亏 RE、sa/pa/mle/cre/hdfe、非嵌套 areg、面板加权及多维聚类 | [手册](https://www.stata.com/manuals/xtxtreg.pdf) |
| G30 | P · P1 | FE/RE 的 u/e/ue/xbu T166–176 | 额外面板预测边界、Mundlak、一般/降秩 Hausman、sigmamore/sigmaless | [手册](https://www.stata.com/manuals/xtxtregpostestimation.pdf) |
| G31 | P · P1 | ADF 临界值、VAR(1)/(2)、稳定性及 Granger T221–234 | ADF drift 或 25–250 有效样本之外、VAR 外生和动态预测、Newey–West 缺口/权重、ARIMA、动态面板及协整 | [手册](https://www.stata.com/manuals/tsdfuller.pdf) |
| G32 | P · P1 | OLS 映射与面板、GLM、Poisson、VAR 所测预测 T096–100、T166–176、T182–198、T228–230 | 一般动态样本、稳健/加权预测区间和各模型其余预测类型 | [手册](https://www.stata.com/manuals/rpredict.pdf) |
| G33 | P · P1 | if、over、连续 atmeans、区间、predict(xb)、post、配对和单轴图 T115–140 | 复杂可估性、权重、分类 atmeans、asbalanced、非条件 VCE、完整图形语法 | [手册](https://www.stata.com/manuals/rmargins.pdf) |
| G34 | P · P1 | 独立系数多约束与简单 testparm i. T090、T092 | 一般线性和非线性约束、降秩检验、coeflegend、imtest、额外 IC | [手册](https://www.stata.com/manuals/rtest.pdf) |
| G35 | P · P2 | 保留模型会话与 estimates，并可读取 margins 发布矩阵 | 跨会话持久化、完整 estimates table、collect/table/dtable/etable | [手册](https://www.stata.com/manuals/restimates.pdf) |
| G36 | P/D · P1 | delete-one、删簇 jackknife、带种子 OLS bootstrap T235–240 | 一般估计器/表达式、分层和簇 bootstrap、其他 CI、permute、调查设计、MI、多层；随机流仍不同 | [手册](https://www.stata.com/manuals/rbootstrap.pdf) |
| G37 | P · P1 | Poisson、所测规范链接 GLM、离散族稳健 VCE、预测及 gof T181–200 | 其他链接和分布、尺度覆盖、Gaussian 稳健、负二项、分位数、DID/teffects、SEM、贝叶斯、生存和空间 | [手册](https://www.stata.com/manuals/rglm.pdf) |
| G38 | P · P2 | 单个 at() 轴的边际和 CI 图 T139 | graph/twoway、多个轴或分组绘图、出版图形与图形存储 | [手册](https://www.stata.com/manuals/rmarginsplot.pdf) |

建议优先补齐扩展缺失在更广分组和标签路径的一致性，以及模型数据修改后的样本绑定。弱工具稳健推断、复杂边际可估性和多维聚类需要独立基准。DTA 超出当前格式、通用脚本、调查与专用估计器仍按项目定位评估。保留原生 Stata 对照入口。[既有对照步骤](../tests/stata/README.md)
