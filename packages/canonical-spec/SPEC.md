# 规范文本清洗与长度前缀完整性指纹规格（Canonical Spec v2.0.0）

---

## 一、管辖边界声明（In-Scope & Out-of-Scope）

- **主管收录范围（In-Scope）**：
  - 跨端共享的确定性文本清洗算法（`cleanCanonicalText`）的精确执行顺序与字符过滤边界；
  - 抗拼接碰撞的 `uint32_be` 字节长度前缀 `SHA-256` 完整性指纹计算规范（`computeUnitHashV2`）；
  - 黄金测试向量文件（`vectors/golden-vectors.json`）的结构约束及 TypeScript 与 Swift 双端逐字节一致性验收准则。
- **绝对排他范围（Out-of-Scope）**：
  - 网页 DOM 抽取、标签剥离与评论回复血缘树重建策略：归口端侧采集规格与 `docs/sdd.md`；
  - 语音合成前置口语过滤（如剔除 Emoji 或 SSML 清洗）与 `server_text_sha256` 语音审计摘要：归口 `docs/backend_system_design.md`；
  - 同语种免译路径正文不可篡改的业务流程管控：本规范仅提供确定性清洗与指纹原语，严禁在清洗步骤中执行隐私掩码替换、同义词改写或语义删减。

---

## 二、符号与物理量纲定义

| 符号代号           | 物理或工程意义                                   | 量纲与编码约束                                                                          | 权威归口               |
| :----------------- | :----------------------------------------------- | :-------------------------------------------------------------------------------------- | :--------------------- |
| $T_{\text{raw}}$   | 网页结构化抽取产出的原始文本字符串               | Unicode 字符串                                                                          | 本文档                 |
| $T_{\text{clean}}$ | 经确定性清洗流水线产出的规范正文（`clean_text`） | Unicode NFC 规范字符串                                                                  | 本文档                 |
| $\text{utf8}(s)$   | 字符串 $s$ 的标准 UTF-8 字节序列                 | 无 BOM 字节数组（`Bytes`）                                                              | RFC 3629               |
| $\text{lp}(s)$     | 带大端无符号 32 位字节长度前缀的编码段           | `uint32_be(len(utf8(s))) \|\| utf8(s)`，总字节长度满足 $4 + \text{len}(\text{utf8}(s))$ | 本文档                 |
| $H_{\text{unit}}$  | 单个文本单元的规范完整性指纹（`text_sha256`）    | 64 位小写十六进制 `SHA-256` 摘要，满足 `^[0-9a-f]{64}$`                                 | 本文档 / `docs/sdd.md` |

---

## 三、确定性文本清洗规范（`cleanCanonicalText`）

双端实现必须严格按以下先后顺序执行纯函数变换，不得调换阶段次序，且不得依赖操作系统或运行时版本相关的区域设置（Locale）或 Emoji 字典表：

### 3.1 单遍 HTML 实体解码

从左至右单遍扫描 $T_{\text{raw}}$，遇到 `&` 时在有限扫描窗口内定位最近的 `;`（若提前遇到 `&` 或空白符则放弃当前匹配并原样保留）：

- **标准命名实体**：仅解码 `&amp;`（`&`）、`&lt;`（`<`）、`&gt;`（`>`）、`&quot;`（`"`）、`&apos;`（`'`）与 `&nbsp;`（`U+0020`）；
- **十进制与十六进制数字字符引用**：解码 `&#<digits>;` 与 `&#x<hex>;` / `&#X<hex>;`；仅当解析所得码位 $c$ 满足合法 Unicode 标量值约束（$0 \le c \le \text{0x10FFFF}$ 且不属于 UTF-16 代理区 $\text{0xD800} \le c \le \text{0xDFFF}$）时替换为对应标量字符，非法或越界引用原样保留；
- **禁止二次解码**：解码结果直接写入输出缓冲，不再二次解析（例如 `&amp;lt;` 解码为 `&lt;`）。

### 3.2 换行符统一

将全部 `CRLF`（`\r\n`）替换为 `LF`（`\n`），再将剩余独立 `CR`（`\r`）替换为 `LF`（`\n`）。

### 3.3 Unicode NFC 规范化

对字符串执行标准 Unicode 规范等价合成（`NFC`，对应 ECMAScript `String.prototype.normalize("NFC")` 与 Foundation `precomposedStringWithCanonicalMapping`），确保分解态字符（如 `e + U+0301`）收敛至唯一预组合码位（`é`）。

### 3.4 禁用控制符、零宽字符与双向覆盖符剥离

逐个检查 Unicode 标量码位 $c$，按以下规则剔除不可见干扰字符，同时显式保留 `U+200D`（`ZWJ`）与 `U+FE0F`（`VS-16`）以完整维持合法 Emoji 复合序列：

- **ASCII C0 控制符**：剔除 $0 \le c \le \text{0x001F}$，但保留水平制表符 `\t`（`U+0009`）与换行符 `\n`（`U+000A`）；
- **DEL 与 C1 控制符**：剔除 `U+007F` 及 $\text{0x0080} \le c \le \text{0x009F}$；
- **游离零宽与方向标记**：剔除 `U+200B`、`U+200E`、`U+200F`、`U+2060` 与 `U+FEFF`；
- **Unicode 双向文本覆盖与隔离控制符**：剔除 $\text{0x202A} \le c \le \text{0x202E}$ 与 $\text{0x2066} \le c \le \text{0x2069}$。

### 3.5 连续空行折叠与首尾空白裁剪

- 将任意连续出现不少于 `3` 个的换行符（`\n{3,}`）折叠为双换行符（`\n\n`）；
- 按显式固定空白字符集合 `{ U+0020, U+0009, U+000A, U+00A0, U+3000 }` 剥离首尾空白字符，避免不同运行时的 `trim` 字符集实现差异。

---

## 四、长度前缀完整性指纹规范（`computeUnitHashV2`）

为彻底消除无定界或脆弱分隔符拼接引发的边界碰撞风险（例如 `{unitId: "ab", authorId: "c", cleanText: "x"}` 与 `{unitId: "a", authorId: "bc", cleanText: "x"}`），单元完整性指纹按以下精确二进制布局计算：

$$P = \text{lp}(\texttt{unitId}) \;\|\; \text{lp}(\texttt{authorId}) \;\|\; \text{lp}(T_{\text{clean}})$$

$$H_{\text{unit}} = \text{hex\_lower}(\text{SHA-256}(P))$$

关键约束：

- 长度前缀必须取各字段 UTF-8 编码后的实际字节长度（`byteLength`），严禁使用 UTF-16 码元长度或字素簇计数；
- 每个长度前缀固定占 `4` 字节，按大端序（`uint32_be`）无符号整数编码；
- 摘要固定输出 `64` 位小写十六进制 ASCII 字符串。

---

## 五、跨端一致性验收准则

- 共享黄金测试向量文件 `packages/canonical-spec/vectors/golden-vectors.json` 为双端唯一权威基准，覆盖边界防碰撞对、多字节 CJK 与标点、Emoji ZWJ 复合序列与游离零宽字符、双向覆盖符、HTML 实体与 NFC 归一化、实体夹带控制符、换行折叠与边界空串场景；
- TypeScript 实现（`packages/canonical-spec/src/`）与 Swift 实现（`ios/SharedKit/Security/CanonicalSpecV2.swift`）必须在自动化测试中直接读取同一份向量文件，并对全部向量的 `expectedClean` 与 `expectedHash` 达成 `100%` 逐字节一致。
