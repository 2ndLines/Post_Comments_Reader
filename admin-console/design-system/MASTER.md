# Post&Comments Reader 管理后台全局设计系统规范

## 一、管辖边界声明与符号说明

### 1.1 管辖边界声明

* 主管收录范围：本文档定义 `Post&Comments Reader` 管理后台前端应用 `admin-console` 的全局视觉与交互设计系统，涵盖合规区域强隔离应用壳层、基于角色的侧边栏导航信息架构、亮暗双模式高对比度色彩变量、字体排印与物理量纲数值格式、纯 SVG 图标规范、无位移悬停与键盘焦点无障碍规则、`shadcn/ui` 组件选型及治理图表组件规范。
* 绝对排他范围：移动端客户端界面设计归口 `design/design-system/`；跨端枚举、运行时参数结构与门禁指标真值归口 `contracts/`；后台后端接口协议、数据库表结构与零信任网关部署归口《管理后台系统设计文档》与《安全工程与运维规范》；独立加密合规审计库对本后台全部日常角色不可见且不可访问。本设计系统严禁包含任何本地截图上传入口、光学字符识别配置项、自由文本提示词输入框、内容推荐排行模块、无条件用户翻页列表，以及原帖或评论正文、完整原始外链、私有缓存音频播放或第三方平台登录凭证查看视图。

### 1.2 分层规范覆盖规则

实现任意管理后台页面时，前端研发必须按以下优先级读取设计规范：
1. 优先读取 `admin-console/design-system/pages/` 目录下对应的页面级设计规范文件。若页面规范定义了专属布局网格、字段组或交互状态，以页面规范为准。
2. 全局色彩语义、排印字号、无障碍对比度、键盘焦点环及架构红线约束，一律严格遵循本 `MASTER.md` 规范，页面级文件不得降级或豁免。
3. 全部界面菜单、指标标题、按钮动词、表单标签、空状态、确认弹窗与异常报错文本，统一引用 `admin-console/design-system/ui_copy_spec.md` 定义的标准词条。

### 1.3 自定义符号与外部参数接口说明

本文档引用的跨域治理阈值与运行参数统一采用抽象符号表达，具体运行真值由区域配置中心或对应权威归口规范注入，严禁在前端代码中硬编码未标定常量。

| 符号代号 | 物理或业务意义 | 量纲与数学约束 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $T_{\text{admin\_idle\_min}}$ | 管理后台会话连续无操作自动锁定与令牌失效阈值 | 分钟 `min`，正整数 | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| $W_{\text{ops\_audit\_days}}$ | 后台内部操作审计记录最短留存周期 | 天 `days`，正整数 | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| $N_{\text{log\_exp\_max}}$ | 单次脱敏异常日志导出的最大记录条数上限 | 条，正整数 | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |
| $B_{\text{log\_exp\_bytes}}$ | 单次脱敏异常日志导出的最大文件体积上限 | 字节 `Bytes`，正整数 | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |
| $T_{\text{hedge}}$ | 主线语音合成触发备用路并发对冲的提前量阈值 | 毫秒 `ms`，$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | `contracts/runtime_params.schema.json` |
| $T_{\text{tts\_timeout}}$ | 主线语音合成首包超时切换至备用路的阈值 | 毫秒 `ms`，整数 $\ge 100$ | `contracts/runtime_params.schema.json` |
| $\eta_{\text{pub}}$ | `PUBLIC` 公开缓存域云端音频切片命中率目标值 | 百分比，$\eta_{\text{pub}} \in (0, 100\%)$ | `contracts/runtime_params.schema.json` |
| $T_{\text{priv\_ttl}}$ | `PRIVATE` 私有缓存云端加密对象最长存活时间 | 分钟 `min`，整数 $\ge 1$ | `contracts/runtime_params.schema.json` |
| $\theta_{\text{cost\_warn}}$ | 算力估算成本占同期折算订阅营收的预警比例阈值 | 百分比，$\theta_{\text{cost\_warn}} \in (0, 100\%)$ | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |
| $\alpha_{\text{exp\_max}}$ | 参数对照实验单个实验分组允许分配的最大线上流量占比 | 百分比，$\alpha_{\text{exp\_max}} \in (0, 50\%]$ | `admin-console/docs/admin_prd.md`、《AI 采编策略与评测规范》 |
| $Q_{\text{comp\_max\_sec}}$ | 单笔客诉工单允许申请人工补偿的云端合成时长上限 | 标准秒 `sec`，正整数 | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |

---

## 二、应用壳层与区域物理强隔离横幅规范

### 2.1 全局桌面控制台壳层结构

管理后台运行于受零信任网关保护的桌面现代浏览器环境，采用顶部固定双顶栏与下部左右分栏组合壳层结构：
1. 顶层固定区域强隔离横幅：高度固定 `40px`，定位采用 `position: sticky; top: 0; z-index: 50;`，宽度铺满视口 `100%`，严禁提供关闭按钮或折叠开关，不随页面垂直滚动隐藏。
2. 次级全局状态顶栏：高度固定 `52px`，定位采用 `position: sticky; top: 40px; z-index: 40;`，左侧放置侧边栏折叠触发器与当前模块路径面包屑，右侧放置数据刷新时间戳、会话无操作自动锁定剩余计时徽章、亮暗主题切换按钮、当前管理员账号标识与角色徽章。
3. 下部主框架：采用 `shadcn/ui` 的 `<SidebarProvider>` 包裹左侧导航栏 `<Sidebar>` 与右侧 `<SidebarInset>` 主工作区。侧边栏展开宽度为 `256px`，折叠图标轨宽度为 `64px`。主工作区内层容器最大宽度为 `1600px`，桌面端标准内边距为 `24px`，区块垂直间距为 `24px`。

### 2.2 合规区域强隔离横幅与锁定徽章

为在视觉上严防管理员混淆部署环境或误以为操作跨区生效，顶部区域强隔离横幅根据当前实例部署的 `RegionCode` 枚举值渲染截然不同的专属配色、SVG 图标与双线分隔底边：

| 区域枚举码 `RegionCode` | 亮色模式横幅样式 | 暗色模式横幅样式 | 锁定徽章样式与 Lucide 图标 | 强制交互防呆规则 |
| :--- | :--- | :--- | :--- | :--- |
| `CN-Region` | 背景 `#F0FDFA`，底边框 `2px solid #0F766E`，主文本 `#134E4A`，对比度 `9.8:1` | 背景 `#042F2E`，底边框 `2px solid #14B8A6`，主文本 `#CCFBF1`，对比度 `11.4:1` | 胶囊填充 `#115E59`，文本 `#FFFFFF`，对比度 `7.6:1`，左侧前置 `<ShieldCheck />` 与 `<Lock />` | 严禁渲染区域切换下拉菜单；所有参数提交、供应商切流、缓存清理、日志导出与配额补偿确认弹窗 `<DialogHeader>` 必须二次渲染同一区域锁定徽章 |
| `Global-Region` | 背景 `#EEF2FF`，底边框 `2px solid #4338CA`，主文本 `#312E81`，对比度 `10.6:1` | 背景 `#1E1B4B`，底边框 `2px solid #818CF8`，主文本 `#E0E7FF`，对比度 `11.1:1` | 胶囊填充 `#3730A3`，文本 `#FFFFFF`，对比度 `8.6:1`，左侧前置 `<Globe />` 与 `<Lock />` | 同上；检测到持跨区令牌请求时立即阻断渲染并展示跨区拒绝全屏错误视图 |

---

## 三、RBAC 侧边栏导航信息架构与权限可见性规则

### 3.1 角色标识对齐

前端权限守卫与路由树严格映射以下角色标识：`DEVOPS` 对应开发运维，`PM` 对应产品经理，`OPERATIONS` 对应业务运营，`SUPPORT` 对应客服支持，`APPROVER` 对应安全与治理审批。

### 3.2 侧边栏导航树与角色权限可见性矩阵

无访问权限的二级菜单项在侧边栏 DOM 中彻底移除，不得仅做视觉置灰；直接输入无权限 URL 访问时由前端路由守卫与后端鉴权中间件同步拦截并返回 `403` 状态视图。

| 一级导航分组 | 二级菜单名称 | 路由路径 | Lucide 图标 | `DEVOPS` | `PM` | `OPERATIONS` | `SUPPORT` | `APPROVER` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 开发运维与监控 | SLO 与零容忍告警 | `/ops/slo-gates` | `Activity` | 查看与告警维护 | 只读查看 | 不可见 | 不可见 | 只读查看 |
| 开发运维与监控 | AI 编排与语种质量 | `/ops/ai-sanity` | `ShieldAlert` | 只读查看 | 只读查看 | 不可见 | 不可见 | 只读查看 |
| 开发运维与监控 | 供应商切流与缓存治理 | `/ops/providers-cache` | `Network` | 提交变更与紧急熔断 | 不可见 | 不可见 | 不可见 | 复核审批与查看 |
| 开发运维与监控 | 源站采集健康度 | `/ops/domain-health` | `GlobeLock` | 只读查看 | 只读查看 | 不可见 | 不可见 | 只读查看 |
| 开发运维与监控 | 脱敏异常日志 | `/ops/sanitized-logs` | `FileSearch` | 检索与白名单导出 | 不可见 | 不可见 | 不可见 | 导出审计只读 |
| 业务运营与成本 | 账户活跃与订阅转化 | `/business/accounts-subscriptions` | `Users` | 仅查看规模与并发 | 只读查看 | 只读查看 | 不可见 | 只读查看 |
| 业务运营与成本 | 算力成本与毛利核算 | `/business/compute-margin` | `Calculator` | 仅查看算力用量 | 只读查看 | 查看与维护费率表 | 不可见 | 只读查看 |
| 业务运营与成本 | 配额分布与耗尽转化 | `/business/quota-analytics` | `BarChart3` | 不可见 | 只读查看 | 只读查看 | 不可见 | 只读查看 |
| 业务运营与成本 | 预置静态样帖管理 | `/business/preset-demos` | `FileAudio` | 不可见 | 只读查看 | 提交上下架与更新 | 不可见 | 复核审批与查看 |
| 产品体验与实验 | 脱敏收听行为分析 | `/product/listening-behavior` | `Headphones` | 只读查看 | 只读查看 | 只读查看 | 不可见 | 只读查看 |
| 产品体验与实验 | 动态运行时参数 | `/product/runtime-params` | `SlidersHorizontal` | 提交技术参数组变更 | 提交重排与交互参数组 | 提交商业参数组变更 | 不可见 | 全量只读与审批 |
| 产品体验与实验 | 参数对照实验 | `/product/ab-experiments` | `FlaskConical` | 只读查看 | 提交实验创建与推全 | 不可见 | 不可见 | 复核审批与查看 |
| 客服合规与审批审计 | 单点账户核查与补偿 | `/governance/account-lookup` | `SearchCheck` | 不可见 | 不可见 | 不可见 | 精确查询与提交补偿 | 审阅补偿工单 |
| 客服合规与审批审计 | 数据擦除履约追踪 | `/governance/erasure-tracking` | `Trash2` | 查看进度与失败重试 | 不可见 | 不可见 | 按工单查看状态 | 合规履约监督 |
| 客服合规与审批审计 | 异人复核审批台 | `/governance/approvals` | `CheckCheck` | 仅查看本人提交记录 | 仅查看本人提交记录 | 仅查看本人提交记录 | 仅查看本人提交记录 | 全局待审队列与审批 |
| 客服合规与审批审计 | 内部操作审计日志 | `/governance/audit-logs` | `ScrollText` | 不可见 | 不可见 | 不可见 | 不可见 | 全局只读检索 |

### 3.3 字段级脱敏与异人复核界面约束

1. 财务字段按角色裁剪：`DEVOPS` 访问 `/business/accounts-subscriptions` 与 `/business/compute-margin` 时，后端响应不返回订阅单价、净营收金额、供应商结算费率、估算成本金额与边际毛利率字段；前端自动隐藏对应金额卡片，仅展示活跃连接数、Token 数量、合成字符数、折算标准秒数 `sec` 及对冲冗余比例。
2. 异人复核自提自批拦截：在 `/governance/approvals` 详情抽屉与审批弹窗中，若待审单据的 `proposed_by_admin_id` 与当前登录审批人的 `approver_admin_id` 相同，前端强制将 `批准并生效` 按钮设为 `disabled` 状态，并在按钮上方渲染高对比紫色提示条，说明提交人与审批人不得为同一账号且后端会返回 `MAKER_CHECKER_VIOLATION` 阻断。

---

## 四、色彩语义与高对比度变量规范

管理后台同时支持标准亮色模式与低发光高对比暗色模式，默认跟随运维值班偏好可持久化切换。全部文本与背景组合的相对亮度对比度严格满足 WCAG AA 标准即不低于 `4.5:1`，核心数据与告警文本达到 WCAG AAA 标准即不低于 `7.0:1`。

### 4.1 基础表面、边框与文本变量

| 语义角色 | CSS 变量名 | 亮色模式 Hex 与对比度 | 暗色模式 Hex 与对比度 | 适用范围 |
| :--- | :--- | :--- | :--- | :--- |
| 画布底色 | `--bg-canvas` | `#F8FAFC` | `#090D16` | 页面主工作区底层背景 |
| 容器表面 | `--bg-surface` | `#FFFFFF` | `#0F172A` | 指标卡片、数据表、侧边栏、模态框底色 |
| 次级填充表面 | `--bg-muted` | `#F1F5F9` | `#1E293B` | 表头底色、代码块底色、只读输入框背景 |
| 悬停高亮表面 | `--bg-hover` | `#E2E8F0` | `#1E293B` | 表格行悬停、侧边栏菜单项悬停背景 |
| 默认边框 | `--border-default` | `#CBD5E1` | `#334155` | 卡片外框、表格行分隔线、输入框默认边框 |
| 强分隔边框 | `--border-strong` | `#94A3B8` | `#475569` | 模块分区线、焦点外围辅助线 |
| 主层级文本 | `--text-primary` | `#0F172A`，对白底 `19.3:1` | `#F8FAFC`，对表面 `15.6:1` | 页面标题、核心指标数值、表格主数据 |
| 次要说明文本 | `--text-secondary` | `#334155`，对白底 `9.7:1` | `#CBD5E1`，对表面 `10.8:1` | 卡片副标题、表单标签、长句说明 |
| 辅助与单位文本 | `--text-muted` | `#475569`，对灰底 `6.8:1` | `#94A3B8`，对次级表面 `4.9:1` | 物理量纲后缀、时间戳、空状态补充说明 |
| 键盘焦点环 | `--focus-ring` | `#1D4ED8` | `#60A5FA` | 全局 `:focus-visible` 外发光指示环 |

### 4.2 动作与治理状态语义色

所有状态色在色相环上保持正交独立，严禁混用 P0 零容忍红线告警色、毛利预警色与待异人复核状态色。

| 语义状态 | CSS 变量前缀 | 亮色模式表面 / 边框 / 文本 | 暗色模式表面 / 边框 / 文本 | 实心按钮或徽章填充与文字 | 强制配对图标 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 主操作 Primary | `--color-primary` | `#EFF6FF` / `#2563EB` / `#1E3A8A` `9.4:1` | `#172554` / `#3B82F6` / `#DBEAFE` `11.3:1` | 亮 `#1E40AF` 配 `#FFFFFF` `9.1:1`；暗 `#2563EB` 配 `#FFFFFF` `5.2:1` | 依具体动作匹配 |
| P0 零容忍红线告警 | `--status-p0-critical` | `#FEF2F2` / `#DC2626` / `#991B1B` `8.3:1` | `#450A0A` / `#EF4444` / `#FECACA` `9.6:1` | 亮 `#B91C1C` 配 `#FFFFFF` `6.5:1`；暗 `#991B1B` 配 `#FFFFFF` `8.9:1` | `OctagonAlert` |
| 毛利与阈值预警 | `--status-warning` | `#FFFBEB` / `#D97706` / `#92400E` `7.5:1` | `#451A03` / `#F59E0B` / `#FDE68A` `10.8:1` | 亮 `#B45309` 配 `#FFFFFF` `5.0:1`；暗 `#92400E` 配 `#FFFFFF` `7.8:1` | `TriangleAlert` |
| 待异人复核状态 | `--status-pending-review` | `#F5F3FF` / `#7C3AED` / `#5B21B6` `8.9:1` | `#2E1065` / `#A78BFA` / `#EDE9FE` `11.2:1` | 亮 `#6D28D9` 配 `#FFFFFF` `6.7:1`；暗 `#5B21B6` 配 `#FFFFFF` `8.9:1` | `UserCheck` |
| 达标与已生效状态 | `--status-healthy` | `#ECFDF5` / `#059669` / `#065F46` `7.6:1` | `#022C22` / `#10B981` / `#A7F3D0` `11.5:1` | 亮 `#047857` 配 `#FFFFFF` `5.5:1`；暗 `#065F46` 配 `#FFFFFF` `7.6:1` | `CheckCircle2` |

---

## 五、字体排印与物理量纲数值规范

### 5.1 字体族定义

* 界面与中文正文无衬线字体栈：`--font-sans: 'Fira Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, -apple-system, sans-serif;`
* 代码、哈希、枚举与等宽数值字体栈：`--font-mono: 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;`

### 5.2 字号、字重与行高层级

| 排版层级 | 字号 | 行高 | 字重 | 字体栈 | 适用组件 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 页面主标题 | `20px` / `1.25rem` | `28px` | `600` | `--font-sans` | 页面顶部唯一 `<h1>` |
| 模块分区标题 | `16px` / `1rem` | `24px` | `600` | `--font-sans` | 区块分组 `<h2>`、模态框标题 `<DialogTitle>` |
| 卡片与表头标题 | `14px` / `0.875rem` | `20px` | `600` | `--font-sans` | 指标卡标题、`<TableHead>`、表单 `<Label>` |
| 正文与表格单元格 | `14px` / `0.875rem` | `20px` | `400` | `--font-sans` | 说明正文、下拉选项、常规表格文本列 |
| 核心指标大数字 | `24px` / `1.5rem` | `32px` | `600` | `--font-mono` | KPI 指标卡主读数，强制启用 `tabular-nums` |
| 代码与枚举徽章 | `12px` / `0.75rem` | `16px` | `500` | `--font-mono` | 契约枚举值、`ephemeral_task_id`、`Sha256Hex`、错误码 |
| 辅助元数据与单位 | `12px` / `0.75rem` | `16px` | `400` | `--font-sans` | 单位后缀、更新时间戳、表单范围约束说明 |

### 5.3 等宽数字与物理量纲强制展示规则

1. 等宽对齐规则：凡展示计数器、延迟、时长、字节容量、金额、百分比、重排权重、置信区间、`p-value` 或时间戳的 DOM 节点，必须声明 `font-variant-numeric: tabular-nums lining-nums;`，防止定时轮询刷新或表格垂直对齐时产生字符宽度跳动。
2. 物理量纲后缀强制显示：凡涉及时间、容量、偏移与响度的指标卡、图表坐标轴、Tooltip 与参数输入框，必须显式标明标准物理单位：`ms`、`sec`、`min`、`hours`、`days`、`Bytes`、`LUFS`、`dBTP`。输入框采用右侧内嵌只读单位后缀块渲染，严禁出现无单位裸数值。
3. 哈希与匿名标识截断展示：`Sha256Hex` 与 `ephemeral_task_id` 采用 `--font-mono` 渲染；表格列宽受限时可展示前 `8` 位与后 `6` 位并提供一键复制完整字符串按钮，复制按钮必须附带明确 `aria-label`。

---

## 六、纯 SVG 图标、无位移交互与无障碍规范

### 6.1 纯 SVG 图标规范

1. 图标源唯一性：全局统一使用 `lucide-react` 矢量 SVG 图标组件，固定 `24x24` 视口与 `1.75` 描边宽度。严禁在导航栏、指标卡、状态标签、告警框、空状态或按钮中使用任何 Emoji 字符充当图标。
2. 尺寸分级：导航项、按钮前置图标、表头排序图标与状态徽章内图标统一使用 `16px` 即 `w-4 h-4`；置顶告警横幅与空状态中心图形统一使用 `20px` 即 `w-5 h-5`。
3. 语义无障碍属性：旁侧已有可见文字标签的图标必须添加 `aria-hidden="true"`；仅包含图标的操作按钮如复制哈希、展开详情行、清空筛选条件，必须在 `<button>` 元素上声明准确的中文 `aria-label`，且点击热区尺寸不小于 `32px x 32px`。

### 6.2 无位移悬停态与动效规范

1. 严禁几何位移变形：按钮、指标卡、可点击表格行与标签页在 `:hover` 或 `:active` 状态下，严禁使用 `transform: scale(...)` 或 `transform: translateY(...)`，确保悬停交互期间页面累积布局偏移恒等于 `0`。
2. 状态反馈通道：所有可点击交互元素必须声明 `cursor: pointer;`；悬停反馈仅通过背景色 `--bg-hover` 或边框色 `--border-strong` 的平滑颜色过渡实现，过渡属性限定为 `transition-property: color, background-color, border-color, opacity; transition-duration: 150ms; transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);`。
3. 减弱动态效果适配：全局样式表必须包含 `@media (prefers-reduced-motion: reduce)` 规则，开启系统减弱动态效果时将所有过渡时长降至 `0ms` 并停用骨架屏流光动画。

### 6.3 键盘焦点环与屏幕阅读器播报

1. 可见焦点环：严禁在未提供替代方案时声明 `outline: none`。所有原生与 `shadcn/ui` 交互组件统一采用 `:focus-visible` 双层高对比焦点环：内层 `2px` `--bg-surface` 留白隔离环，外层 `2px` `--focus-ring` 实心高亮环。
2. 动态区域语义播报：P0 零容忍告警横幅与紧急熔断确认区挂载 `role="alert"` 与 `aria-live="assertive"`；异步参数 Schema 校验结果、离线黄金评测集运行进度与表格筛选计数更新挂载 `aria-live="polite"`。

---

## 七、基础组件选型与响应式布局规范

### 7.1 `shadcn/ui` 标准组件映射

| 交互场景 | 强制选用组件 | 结构与实现约束 |
| :--- | :--- | :--- |
| 全局侧边导航 | `SidebarProvider`, `Sidebar`, `SidebarContent`, `SidebarGroup` | 顶层布局统一包裹 `SidebarProvider`，支持键盘快捷键与按钮切换折叠态 |
| 结构化数据列表 | `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell` | 必须使用完整原生表格语义结构，禁止用 `div` 网格模拟数据表；数值列右对齐，枚举与标识列左对齐 |
| 同页子视图切换 | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` | 必须显式指定 `defaultValue` 并与 URL 查询参数同步，支持方向键切换焦点 |
| 高危确认与审批详情 | `Dialog`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogFooter` | 所有破坏性操作、切流、导出、参数提交与异人审批必须使用模态 `Dialog`，严禁将页内 `Alert` 伪装成弹窗 |
| 侧滑详情抽屉 | `Sheet`, `SheetContent`, `SheetHeader`, `SheetTitle` | 用于查看单条审计日志快照、脱敏异常堆栈详情或黄金评测集回归明细，宽度 `560px` 至 `720px` |
| 页内置顶状态提示 | `Alert`, `AlertTitle`, `AlertDescription` | 用于页内固定展示 P0 告警、毛利超阈值预警或只读权限提示 |
| 结构化表单输入 | `Form`, `FormField`, `FormItem`, `FormLabel`, `FormControl`, `FormMessage` | 每一个输入框必须绑定可见 `<FormLabel>`，严禁仅依赖 `placeholder` 充当标签；失焦 `onBlur` 与提交时双重触发校验 |

### 7.2 响应式断点适配规则

* 宽屏桌面工作站 `>= 1440px`：侧边栏默认展开 `256px`，核心指标卡采用每行 `4` 列网格，左右双栏参数 Diff 视图并排展示。
* 标准笔记本视口 `1024px` 至 `1439px`：侧边栏可手动折叠至 `64px`，指标卡采用每行 `2` 至 `3` 列自适应网格，宽表格保持完整列展示。
* 平板与分屏视口 `768px` 至 `1023px`：侧边栏自动转为抽屉式覆盖层，参数 Diff 视图自动切换为行内上下对比模式，数据表格外层包裹 `overflow-x-auto` 容器并固定左侧首列标识列。
* 窄屏应急值班视口 `375px` 至 `767px`：页面切换为单列垂直流式布局，零水平视口滚动，优先置顶展示区域锁定横幅、P0 零容忍计数器与服务端紧急降级状态。

---

## 八、治理与监控图表组件选型规范

所有可视化图表统一基于 `Recharts` 与 `shadcn/ui` 图表原语封装，图表卡片底部或折叠区必须提供同源结构化数据表切换入口，确保键盘与屏幕阅读器用户可读取精确数值。严禁使用三维立体图表、仪表盘指针盘或超过 `4` 个分类的饼图。

### 8.1 SLO P50/P95/P99 时延趋势图

* 图表类型：多序列线性折线图 `LineChart`，折线插值强制设为 `type="linear"`，严禁使用平滑样条插值掩盖瞬时延迟毛刺。
* 视觉编码：P95 主控线使用 `2px` 实线 `--color-primary`；P99 尾延迟线使用 `1.75px` 长虚线 `strokeDasharray="6 4"`；P50 中位线使用 `1.5px` 点线 `strokeDasharray="2 3"` `--text-muted`。
* 门禁参考线：使用 `<ReferenceLine y={threshold} />` 水平红色虚线叠加 `contracts/slo_gates_config.json` 对应阈值，例如 `ttfa_same_lang_cold_p95_ms = 1500 ms`、`ttfa_cross_lang_cold_p95_ms = 2800 ms`、`ttfa_cache_hit_p95_ms = 300 ms`，并在右端直接标注带 `ms` 单位的门禁值。

### 8.2 P0 零容忍置顶状态卡组

* 组件形态：高优先级等宽状态卡网格，置于 `/ops/slo-gates` 首屏最上方，完整映射 `contracts/slo_gates_config.json` 中 `p0_zero_tolerance_counters` 的全部计数器。
* 状态切换逻辑：当计数等于 `0` 时，卡片采用默认边框与绿色 `<CheckCircle2 />` 正常标识；当任一计数器增量大于 `0` 时，卡片立即切换为 `--status-p0-critical` 深红填充与 `2px` 实线红框，前置 `<OctagonAlert />` 图标，不添加高频闪烁动画，直接展示异常增量数值、最近触发时间窗口与关联服务版本号。

### 8.3 Token/TTS 与对冲冗余成本堆叠图

* 图表类型：按时间周期排列的垂直堆叠柱状图 `BarChart`。
* 数据分层：下层实心蓝色柱块表示有效采纳的 LLM Token 或主备实际输出 TTS 字符成本；上层叠加琥珀色斜纹图案 `<pattern>` 柱块，独立标示因超出 $T_{\text{hedge}}$ 触发并发对冲但最终未采用的冗余合成字符与对应成本；双轴或独立子图叠加算力成本占营收比折线与 $\theta_{\text{cost\_warn}}$ 预警水平线。

### 8.4 配额消耗区间分布图

* 图表类型：按 `SubscriptionTier` 即 `FREE`、`PLUS`、`PRO` 分组的垂直柱状分布图或水平条形图。
* 区间划分：横轴固定按月度标准时长配额消耗占比切分为 `0%-25%`、`25%-50%`、`50%-80%`、`80%-99%`、`100%` 各区间，柱顶直接渲染账户占比百分比标签与等宽数字，辅助运营识别配额耗尽分布特征。

### 8.5 参数变更左右与行内 Diff 视图

* 组件形态：结构化字段级差异对比表，严禁直接渲染未格式化的原始 JSON 文本块供人工肉眼比对。
* 布局与视觉规则：宽屏 `>= 1280px` 默认采用左右双栏对比，左栏显示当前线上生效值及版本号，右栏显示本次申请目标值及变化差值；窄屏支持一键切换行内单栏对比。未变更字段默认折叠，变更字段行高亮背景并在右侧列显式展示契约数学约束条件与物理单位。

### 8.6 A/B 实验显著性对比表

* 组件形态：多指标统计推断对比表，行维度包含完播率、平均收听时长 `sec`、首包出声延迟 P95 `ms`、主动切帖率及单会话估算算力成本。
* 统计列要求：依次展示基准对照组均值、实验组均值、绝对与相对变化量、`95%` 置信区间下限与上限、双侧检验 `p-value` 及内嵌水平置信区间误差棒图形；统计显著退化的护栏指标自动标记 `--status-p0-critical` 警示徽章并阻断一键推全操作。

---

## 九、设计交付前红线与质量核查清单

每次新增或调整管理后台界面设计及原型代码前，必须逐项核验以下条件全部成立：
- [ ] 顶部区域强隔离横幅固定置顶展示当前 `CN-Region` 或 `Global-Region` 锁定徽章，且不存在任何跨区切换下拉控件。
- [ ] 侧边栏菜单与字段可见性严格遵循 RBAC 权限矩阵，审批视图已实现提交人与审批人同一账号时的前端禁用拦截。
- [ ] 全局零 Emoji 图标，全部图标来自 `lucide-react` 纯 SVG 集合，纯图标按钮均具备中文 `aria-label`。
- [ ] 亮色模式与暗色模式下全部正文、辅助说明、按钮与徽章对比度实测均不低于 `4.5:1`。
- [ ] 悬停状态无任何 `scale` 或 `translate` 位移变形，所有交互控件具备 `cursor: pointer` 与 `:focus-visible` 双层焦点环。
- [ ] 全部指标卡、表头、坐标轴与表单项均显式标明 `ms`、`sec`、`min`、`hours`、`days`、`Bytes`、`LUFS`、`dBTP` 等规范物理单位，全部数值启用 `tabular-nums`。
- [ ] 界面与示例数据中零出现 `contracts/slo_gates_config.json` 定义的 `banned_ui_platform_jargon` 禁用词，零截图上传或 OCR 配置项，零自由文本提示词输入框，零无条件用户翻页列表，零正文、完整外链或第三方 Cookie 展示区。
