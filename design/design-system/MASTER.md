# Post&Comments Reader 移动端 iOS 设计系统规范

## 一、管辖边界与符号说明

### 1.1 管辖边界

**主管收录范围。** 本文档定义 `Post&Comments Reader` 移动端 iOS 客户端与系统分享扩展面板的视觉和交互规则。收录内容包括信息层级原则、iOS 27 液态玻璃材质规范、视图层级、安全区尺寸、单手触控区域、亮暗模式色彩令牌、字体字号、物理量纲数值格式、SVG 图标规格、无障碍焦点规则，以及基于 `shadcn/ui` 组件构建的交互原型与 `SwiftUI` 原生组件的映射关系。

**绝对排他范围。** 管理后台桌面界面归口 `admin-console/design-system/`。跨端枚举、流式报文与运行时参数结构归口 `contracts/`。客户端加密存储、网络传输与混音核验实现归口 `docs/sdd.md` 与 `ios/` 核心模块。订阅价格与月度时长配额数值归口《商业化精算与配额配置表》。本规范排除本地截图上传入口、光学字符识别配置项、自由文本提示词输入框、内容推荐列表、后台静默剪贴板读取提示，以及 `contracts/slo_gates_config.json` 中 `banned_ui_platform_jargon` 列出的第三方平台热度和楼层词条。

### 1.2 规范检索优先级

研发人员构建交互原型或编写 `SwiftUI` 视图时，按以下顺序适用规范：
1. 先读取 `design/design-system/pages/` 目录下对应的页面规范文件。页面规范定义的专属分区和状态切换规则优先于通用布局规则。
2. 色彩对比度、排印字阶、最小触控尺寸、键盘与旁白焦点规则以及排他边界，统一适用本 `MASTER.md` 文件。页面规范不得降低上述标准。
3. 界面菜单、状态标签、按钮动词、空状态说明、权限提示、报错文本与确认弹窗词条，统一引用 `design/design-system/ui_copy_spec.md` 中的标准词条。

### 1.3 符号说明

本文档采用抽象符号指代跨规范参数与待标定变量。客户端在运行期从参数配置接口读取实际数值，不在界面层写死待标定参数。

| 符号代号 | 物理意义或业务含义 | 量纲与约束条件 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $H_i$ | 单个文本单元经端侧确定性清洗后的完整性校验摘要 | `256-bit` 十六进制 `SHA-256` 字符串 | 架构已锁定 | `docs/sdd.md`、`contracts/canonical_unit.schema.json` |
| $[N_{\min}, N_{\max}]$ | `STANDARD` 模式下单帖入选播报的评论条数区间 | 正整数条数区间，$1 \le N_{\min} \le N_{\max}$ | 待实验标定 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $N_{\text{brief}}, N_{\text{deep}}$ | `BRIEF` 与 `DEEP` 模式下单帖入选评论条数上限 | 正整数条数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 待实验标定 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $N_{\text{pre}}, C_{\text{batch}}$ | 主程序前台亮屏期间向后预取的帖子篇数与单帖评论条数上限 | 正整数篇数与条数 | 待标定 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $K_{\text{voice}}$ | 单帖会话内除主持人与原帖作者外的评论者独立声线槽容量 | 正整数槽数，$K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/sdd.md` |
| $T_{\text{prev\_guard}}$ | 耳机三击切回上一章节与倒退 `15 sec` 的已播时长分界阈值 | 秒 `sec`，正实数 | 交互阈值配置 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $T_{\text{priv\_ttl}}$ | `PRIVATE` 私有缓存域加密音频切片在云端的最长存活时间 | 分钟 `min`，正整数 | 安全阈值配置 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $M_{\text{bg\_ram}}$ | 音频后台播放期间客户端进程常驻运行内存上限 | 兆字节 `MB`，正整数 | 性能门禁阈值 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $D_{\text{total}}$ | 客户端本地全量持久化数据磁盘占用上限 | 兆字节 `MB`，正整数且大于 `100 MB` | 性能门禁阈值 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $D_{\text{ret}}$ | 未收藏帖子历史快照保留天数上限 | 天 `days`，正整数 | 性能门禁阈值 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $Q_{\text{free}}, Q_{\text{plus}}, Q_{\text{pro}}$ | `FREE`、`PLUS`、`PRO` 档位月度按 `1.0x` 计云端合成时长配额 | 标准分钟每月 `min` | 待商业精算标定 | `docs/prd.md`、《商业化精算与配额配置表》 |
| $P_{\text{plus}}, P_{\text{pro}}$ | `PLUS` 与 `PRO` 档位月度订阅价格 | 法定货币每月 | 待商业精算标定 | `docs/prd.md`、《商业化精算与配额配置表》 |
| $R_{\text{daily}}$ | 单账号单日采编与重生成公平使用调用次数上限 | 次每日，正整数 | 待风控标定 | `docs/prd.md`、`contracts/runtime_params.schema.json` |

---

## 二、信息层级与重点原则

客户端参照 iOS 27 原生播客与音频应用规范，执行以下设计原则：
1. **每屏聚焦单一核心任务。** 队列页主任务是点击帖子卡片收听，播放页主任务是居中大号播放与暂停控制，登录页主任务是通过 Apple 登录。其余次要控制收拢至二级面板或紧凑图标栏。
2. **隐藏内部系统状态与冗余标签。** 不展示后台路线切换提示、账号绑定区域代码、朗读方式标签与音频缓存域分类。首包缓冲仅在迷你播放条副标题与旋转图标呈现加载状态，不弹出警告横幅。全屏播放页仅在配额用尽、离线无网或内容校验失败时显示单条异常横幅。
3. **用户可见文字不出现内部术语与枚举键。** 界面文本排除 `SHA-256`、`AES-256`、`LUFS`、`dBTP`、`PUBLIC`、`PRIVATE`、`TIER_3`、`Tier 3`、`SOLO_RADIO`、`ROUNDTABLE`、`FIRESIDE`、`RAPID_FIRE`、`CROWDSOURCED_LIST`、`声线槽`、`Chapter 0`、`unit_id`、`TUNING_WAIT`、`FALLBACK_ALERT`、`BOOKMARK_CONFIRM`、`TOPIC_SWITCH` 与 `WebKit`。
4. **卡片聚焦摘要与单图预览。** 队列卡片仅显示站点平台名、标题、核心高亮切片及最多一张右侧方形缩略图，超出多图仅在缩略图右下角叠加非交互的 `+N` 玻璃角标，不堆叠徽章，也绝不在界面上直接显示账户区域代号。
5. **主强调色克制聚焦。** 全局主强调色用于主操作按钮、播放进度条、当前发言人标识以及当前选中底部导航标签。卡片标题与文字稿主体保持中性高对比文字色，不整体染蓝。
6. **合规必需项保留并自然融入。** 播放页标题下方按账号归属法规显示单行灰色合成内容声明，`CN-Region` 账号显示人工智能生成合成内容，`Global-Region` 账号显示 AI 合成音频，但界面不印刷地区代码本身。`Tier 3` 源语种下，原文选项设为禁用并显示原因说明。非 `PRO` 档位拦截 `DEEP` 档位，锁屏隐私模式与清除本机数据、注销账号入口保持完整。

---

## 三、视口安全区与 iOS 27 液态玻璃布局

### 3.1 视口尺寸与安全区

设计基准视口采用 iOS 全面屏逻辑尺寸 `393 × 852 pt`，在小于 `440 px` 的移动浏览器视口下自动收起外层仿真机壳边框并铺满屏幕宽度，向下兼容 `375 pt` 宽度且不产生水平滚动溢出：
* **顶部安全区与滚边柔化。** 顶部预留 `54 pt` 状态栏与灵动岛区域，硬件状态栏保持顶层清晰显示，不被模态遮罩模糊覆盖。内容滚动区顶部叠加 `68 pt` 柔和渐变遮罩 `.scroll-edge-top`，确保大标题与卡片上滑时在状态栏下方自然消隐。
* **底部安全区与悬浮安全留白。** 底部预留手势横条空间，悬浮胶囊导航栏位于距底 `22 pt` 处，悬浮迷你播放条位于距底 `92 pt` 处，底部叠加 `164 pt` 多段渐隐遮罩 `.scroll-edge-bottom` 柔化卡片进入悬浮控件底部的过渡，滚动列表底部预留 `176 pt` 内边距防止末张卡片被遮挡。
* **圆角与间距网格。** 布局采用 `8 pt` 基准网格，页面左右内边距为 `16 pt`，卡片间距为 `12 pt`，内容分组卡片与列表容器圆角为 `24 pt`，半屏面板顶部圆角为 `34 pt`，交互按钮与分段选择器统一采用全圆角胶囊形态 `9999 px`。

### 3.2 液态玻璃材质与视图叠加层级

* **液态玻璃材质规范。** 底部悬浮导航栏、悬浮迷你播放条、顶部圆形图标按钮、卡片多图角标以及底部轻提示胶囊统一采用半透明磨砂玻璃材质，启用 `24 px` 背景模糊与高饱和透光、内沿高光描边以及柔和投影。半屏模态抽屉与确认面板的背景遮罩仅使用纯净半透明暗化层而不叠加模糊滤镜，以保持后景缩退卡片边缘清晰。当系统开启减弱透明度辅助功能 `prefers-reduced-transparency: reduce` 时，玻璃控件自动退化为不透明卡片底色加边框描边。
* **视图叠加顺序。** 未登录时仅渲染强制登录界面，隐藏悬浮导航栏与迷你播放条；登录后在页面底层滚动区之上叠加悬浮迷你播放条与悬浮导航栏；点击迷你播放条展开全屏播控抽屉；播放选项面板、导播偏好面板、第三方站点登录页、系统分享扩展面板以及高风险确认弹窗统一从底部滑出覆盖。
* **单手触控区域。** 播放控制按钮、粘贴按钮、返回按钮与列表交互行最小触控高度不低于 `44 pt` 或 `52 pt`，全屏播控中心播放按钮提供 `70 × 70 pt` 触控区，相邻按钮保持安全间距。

---

## 四、亮暗模式色彩与对比度

### 4.1 配色约束

界面配色执行以下规则：
* 禁止使用紫蓝渐变、外发光阴影或高饱和荧光色块；
* 暗色模式采用 `#0B0B0E` 深灰黑画布与 `#1C1C1F` 抬升卡片分层，不使用 `#000000` 纯黑背景；
* 开关控件启用态采用 iOS 系统绿 `#34C759` 与暗色 `#30D158`，其余常规操作采用单色系统蓝。

### 4.2 色彩令牌与对比度

| 语义令牌名称 | 亮色模式色值 | 暗色模式色值 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `--background` | `#F2F2F7` | `#0B0B0E` | 内嵌分组与卡片底层画布背景色 |
| `--card` | `#FFFFFF` | `#1C1C1F` | 内容卡片、分组列表容器与模态面板底色 |
| `--secondary` | `#E5E5EA` | `#26262A` | 图片占位底色、辅助标签底色 |
| `--border` | `#DCDCE2` | `#2C2C32` | 列表内缩进分割线与面板顶边描边 |
| `--foreground` | `#141517` | `#F5F5F7` | 大标题、卡片标题与当前朗读语句主文字色 |
| `--muted-foreground` | `#6B6F76` | `#9BA1AE` | 平台名、高亮摘要切片、组脚注与非当前发言文字 |
| `--primary` | `#007AFF` | `#0A84FF` | 单一主强调色，用于主操作、进度条与当前态 |
| `--switch-on` | `#34C759` | `#30D158` | 原生开关控件开启态底色 |
| `--glass-bg` | `rgba(255, 255, 255, 0.72)` | `rgba(34, 34, 38, 0.76)` | 液态玻璃半透明填充背景 |
| `--status-verified` | 文本 `#0D653D` / 底 `#E6F4EC` | 文本 `#4ADE80` / 底 `#0F2E1E` | 安全校验通过与分享成功图标色 |
| `--status-private` | 文本 `#3730A3` / 底 `#EEF2FF` | 文本 `#A5B4FC` / 底 `#1E1B4B` | 分享转交登录引导图标色 |
| `--status-warning` | 文本 `#854D0E` / 底 `#FEF3C7` | 文本 `#FCD34D` / 底 `#362207` | 配额用尽、无网络离线与导播受限提示色 |
| `--status-danger` | 文本 `#B42318` / 底 `#FEECEB` | 文本 `#FCA5A5` / 底 `#3B1212` | 内容校验失败停播与危险操作警告色 |

---

## 五、字体排印与物理量纲格式

### 5.1 字体族

* **界面与阅读正文字体。** 客户端采用 iOS 系统无衬线字体栈 `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif`。
* **时间与等宽指标字体。** 客户端采用系统等宽字体栈 `"SF Mono", ui-monospace, Menlo, Consolas, monospace` 显示播放时间戳、倍速与网址占位文本。

### 5.2 字阶规格与排版规则

| 字阶令牌 | 字号与行高 | 字重与字距 | 适用元素 |
| :--- | :--- | :--- | :--- |
| `title-large` | `34 px / 41 px` | `700` / `-0.025em` | 一级标签页顶部大标题 |
| `title-section` | `18 px / 24 px` | `600` / `-0.015em` | 全屏播放页帖子标题与模态面板标题 |
| `card-title` | `17 px / 22 px` | `600` / `-0.012em` | 队列卡片与收藏卡片正文标题 |
| `transcript-active` | `21 px / 31 px` | `600` / `-0.014em` | 全屏播放页当前朗读语句正文 |
| `transcript-idle` | `16 px / 25 px` | `400` / `0` | 全屏播放页未播与已播语句正文 |
| `body-row` | `15 px / 21 px` | `400` / `500` | 卡片高亮信息切片与设置列表行标签 |
| `meta-caption` | `12 px / 17 px` | `400` / `+0.012em` | 平台名、时长、组标题、脚注与章节小标题 |
| `micro-label` | `11 px / 14 px` | `600` / `+0.016em` | 底部导航标签、迷你播放条副标题与多图角标 |

* **光学字号与字距分级。** 全站启用 `font-optical-sizing: auto`，大号展示字收紧字距，小号标签适度放宽字距提升清晰度。
* **等宽数字。** 播放进度、倒计时、书签时间戳、剩余配额分钟与磁盘容量均设置 `font-variant-numeric: tabular-nums`。
* **排版禁令。** 禁止使用全大写英文眉标，禁止将标题内单个词语单独变色或倾斜，禁止使用破折号连接元数据。

---

## 六、流体物理动效、材质分级与无障碍规则

1. **即时按压与直接操纵。** 按钮、卡片、开关与分段项在按下瞬间响应触控缩放与形变，禁止等待松手才展示反馈。播放进度滑轨支持指针捕获下 `1:1` 拖拽擦洗，按下时轨道即时加粗并在到达边界时提供渐进橡皮筋阻力。
2. **可中断弹簧与动量投射。** 全屏播放页与底部模态抽屉均从底部沿对称路径弹簧进出，默认采用临界阻尼 `damping 1.0`、`response 0.34 s`，手势回弹采用轻微过冲 `damping 0.85`。用户可在打开或收起动画途中随时重新按住抓手打断并接管实时位置，松手时结合释放速度执行指数衰减动量投射并无缝交接初速度。上层面板叠加时，下层视图轻微缩放退让以表现空间纵深。
3. **材质分级与滚边柔化。** 悬浮导航栏与迷你播放条使用较厚重的 `.glass` 玻璃材质，小号圆形图标按钮与卡片 `+N` 角标使用轻薄 `.glass-chip` 材质。滚动内容与顶部或底部浮动控件交界处采用渐变柔边遮罩，减少生硬分割线。
4. **独立无障碍信号响应。** 样式层独立适配 `prefers-reduced-motion: reduce`、`prefers-reduced-transparency: reduce` 与 `prefers-contrast: more`。开启减动效偏好时将位移动画替换为短促柔和的透明度淡入淡出并取消缩放退让；开启减弱透明度时玻璃退化为不透明卡片底色；开启高对比度时同步增强描边与次级文字对比度。
5. **SVG 矢量图标与焦点环。** 统一使用 `1.75 px` 或 `1.85 px` 线宽内联 `SVG` 图标，禁止使用 Emoji 充当图标或状态标记；所有交互元素提供语义化属性并保留 `2 px` 实线键盘焦点外环。

---

## 七、原型模块与 SwiftUI 组件映射

阶段 C 实现表现层时，原型模块按以下对应关系接入 `ios/SharedKit/Protocols/ServiceProtocols.swift`：

| 原型模块标识 | 对应 SwiftUI 目标组件 | 绑定的底层领域协议与类型 |
| :--- | :--- | :--- |
| `AuthGateView` | `AuthenticationGateView` | 账户会话令牌与挂起分享恢复器 |
| `InboxQueueView` | `InboxQueueScreen` | `IngestionCoordinating.consumeInboxEnvelopes()`、`CanonicalPostItem`、`PasteButton` |
| `MiniPlayerBar` 与 `NowPlayingSheet` | `NowPlayingContainerView` 加 `.tabViewBottomAccessory` 与 `.sheet` | `PlaybackControlling`、`PlaybackSessionState`、切篇与全篇原文开关状态 |
| `PlaybackOptionsSheet` | `PlaybackOptionsSheet` 加 `.presentationDetents` | `PerPostOverride`、`LanguageTier` 与安全校验只读状态 |
| `DirectorPrefsSheet` | `DirectorPreferencesSheet` 加 `.presentationDetents` | `DirectorPreferences`、`DirectorMode`、`DensityTier`、`SubscriptionTier` |
| `ShareExtensionSheetOverlay` | `ShareExtensionRootView` | `ShareExtensionGrabCoordinator`，不引入 `WebKit` 与 `SQLite` |
| `SettingsPrivacyView` | `AccountAndPrivacyScreen` | `KeychainStoring`、`EncryptedPostStoring.performCryptoShredding(scope:)`、`setLockScreenPrivacyEnabled(_:)` |
