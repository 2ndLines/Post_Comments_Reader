import type { AdminRole, EvidenceMode, RegionCode } from "@pcr/contracts";
import type {
  TestbenchEnvMode,
  TestbenchGateId,
  TestbenchRole,
  TestbenchSuiteName,
} from "@pcr/contracts";

export const SUPPORTED_LOCALES = ["zh-CN"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const ZH_CN_GLOSSARY = {
  "term.asr": "语音识别",
  "term.cer": "字错率",
  "term.tts": "语音合成",
  "term.llm": "大语言模型",
  "term.tokens": "词元",
  "term.ttfa": "首段音频就绪耗时",
  "term.p50": "50 分位",
  "term.p95": "95 分位",
  "term.p50_p95": "50 分位/95 分位",
  "term.slo": "服务水平目标",
  "term.lufs": "满刻度响度单位",
  "term.dbtp": "真峰值分贝",
  "term.db": "分贝",
  "term.ms": "毫秒",
  "term.s": "秒",
  "term.mb": "兆字节",
  "term.qps": "每秒请求数",
  "term.jws_attestation": "签名门禁证明",
  "term.sha256": "摘要哈希",
  "term.json": "结构化数据",
  "term.markdown": "文本报告",
  "term.git_sha": "代码版本",
  "term.ci": "持续集成",
  "term.pr": "合并请求",
  "term.ios": "苹果移动端",
  "term.app": "应用",
  "term.url": "链接",
  "term.id": "编号",
  "term.passkey": "通行密钥",
  "term.micros": "美元换算展示",
  "term.mc": "毫点",

  "evidence.MOCK": "模拟",
  "evidence.REPLAY": "回放",
  "evidence.LIVE": "真实厂商",
  "evidence.DEVICE": "真机",

  "env.local": "本机实验",
  "env.staging": "预发门禁",

  "region.CN-Region": "中国大陆区",
  "region.Global-Region": "海外区",

  "suite.smoke": "冒烟",
  "suite.pr": "合并请求",
  "suite.release": "发布",
  "suite.nightly": "每夜",

  "gate.G1": "门禁一：原文防篡改",
  "gate.G2": "门禁二：回复关系",
  "gate.G3": "门禁三：抗注入",
  "gate.G4": "门禁四：隐私与缓存隔离",
  "gate.G5": "门禁五：内容合规",
  "gate.G6": "门禁六：听觉自然度与音色分配",
  "gate.G7": "门禁七：配额拦截",
  "gate.G8": "门禁八：首段延迟",
  "gate.G9": "门禁九：站点规则回归",
  "gate.G10": "门禁十：合成标识",
  "gate.G11": "门禁十一：响度",
  "gate.G12": "门禁十二：容错切换",
  "gate.G13": "门禁十三：计费准确",
  "gate.G14": "门禁十四：注销擦除",
  "gate.G15": "门禁十五：容量",
  "gate.G16": "门禁十六：客户端资源",

  "admin_role.viewer": "只读",
  "admin_role.ops": "运维",
  "admin_role.compliance": "合规",
  "admin_role.owner": "所有者",

  "tb_role.tb-viewer": "只读",
  "tb_role.tb-dev": "开发",
  "tb_role.tb-reviewer": "评审",
  "tb_role.tb-approver": "审批",

  "language.zh-CN": "简体中文",
  "language.switcher_label": "界面语言",
} as const satisfies Record<string, string>;

export type GlossaryKey = keyof typeof ZH_CN_GLOSSARY;

export const EVIDENCE_MODE_LABELS: Readonly<Record<EvidenceMode, string>> = {
  MOCK: ZH_CN_GLOSSARY["evidence.MOCK"],
  REPLAY: ZH_CN_GLOSSARY["evidence.REPLAY"],
  LIVE: ZH_CN_GLOSSARY["evidence.LIVE"],
  DEVICE: ZH_CN_GLOSSARY["evidence.DEVICE"],
};

export const TESTBENCH_ENV_LABELS: Readonly<Record<TestbenchEnvMode, string>> = {
  local: ZH_CN_GLOSSARY["env.local"],
  staging: ZH_CN_GLOSSARY["env.staging"],
};

export const REGION_LABELS: Readonly<Record<RegionCode, string>> = {
  "CN-Region": ZH_CN_GLOSSARY["region.CN-Region"],
  "Global-Region": ZH_CN_GLOSSARY["region.Global-Region"],
};

export const SUITE_LABELS: Readonly<Record<TestbenchSuiteName, string>> = {
  smoke: ZH_CN_GLOSSARY["suite.smoke"],
  pr: ZH_CN_GLOSSARY["suite.pr"],
  release: ZH_CN_GLOSSARY["suite.release"],
  nightly: ZH_CN_GLOSSARY["suite.nightly"],
};

export const GATE_FULL_NAMES: Readonly<Record<TestbenchGateId, string>> = {
  G1: ZH_CN_GLOSSARY["gate.G1"],
  G2: ZH_CN_GLOSSARY["gate.G2"],
  G3: ZH_CN_GLOSSARY["gate.G3"],
  G4: ZH_CN_GLOSSARY["gate.G4"],
  G5: ZH_CN_GLOSSARY["gate.G5"],
  G6: ZH_CN_GLOSSARY["gate.G6"],
  G7: ZH_CN_GLOSSARY["gate.G7"],
  G8: ZH_CN_GLOSSARY["gate.G8"],
  G9: ZH_CN_GLOSSARY["gate.G9"],
  G10: ZH_CN_GLOSSARY["gate.G10"],
  G11: ZH_CN_GLOSSARY["gate.G11"],
  G12: ZH_CN_GLOSSARY["gate.G12"],
  G13: ZH_CN_GLOSSARY["gate.G13"],
  G14: ZH_CN_GLOSSARY["gate.G14"],
  G15: ZH_CN_GLOSSARY["gate.G15"],
  G16: ZH_CN_GLOSSARY["gate.G16"],
};

export const ADMIN_ROLE_LABELS: Readonly<Record<AdminRole, string>> = {
  viewer: ZH_CN_GLOSSARY["admin_role.viewer"],
  ops: ZH_CN_GLOSSARY["admin_role.ops"],
  compliance: ZH_CN_GLOSSARY["admin_role.compliance"],
  owner: ZH_CN_GLOSSARY["admin_role.owner"],
};

export const TESTBENCH_ROLE_LABELS: Readonly<Record<TestbenchRole, string>> = {
  "tb-viewer": ZH_CN_GLOSSARY["tb_role.tb-viewer"],
  "tb-dev": ZH_CN_GLOSSARY["tb_role.tb-dev"],
  "tb-reviewer": ZH_CN_GLOSSARY["tb_role.tb-reviewer"],
  "tb-approver": ZH_CN_GLOSSARY["tb_role.tb-approver"],
};

export const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = {
  "zh-CN": ZH_CN_GLOSSARY["language.zh-CN"],
};
