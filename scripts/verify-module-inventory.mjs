#!/usr/bin/env node
/**
 * System Module Inventory & Dependency Verification Entry (SDD v2.9 / Backend SDD v1.2).
 * Scans actual source/test deliverables for Frontend (iOS) & Converged TypeScript Monorepo modules,
 * enforces absence of deprecated transition artifacts and spec convergence invariants,
 * runs fast redline/contract validation, and optionally executes live checks (--run-checks).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runChecks = process.argv.includes('--run-checks');
const withIos = process.argv.includes('--with-ios');

const MODULES = [
  {
    id: 'F1',
    side: '前端 (iOS)',
    name: '跨进程公共底座与安全存储 (SharedKit)',
    status: '已收敛交付（含统一毫点契约与内存钥匙串测试仓）',
    requiredFiles: [
      'ios/SharedKit/Models/DomainModels.swift',
      'ios/SharedKit/Protocols/ServiceProtocols.swift',
      'ios/SharedKit/Protocols/AccountProtocols.swift',
      'ios/SharedKit/Security/InboxEnvelopeCrypto.swift',
      'ios/SharedKit/Security/KeychainVault.swift',
      'ios/SharedKit/Storage/EncryptedPostStore.swift',
      'ios/Tests/SharedKitTests/SharedKitTests.swift'
    ],
    verifyCmd: 'make test-ios'
  },
  {
    id: 'F2',
    side: '前端 (iOS)',
    name: '安全采集、分享抢抓与非持久网页凭证闭环 (ShareExtensionCore / IngestKit)',
    status: '已收敛交付（nonPersistent WKWebView + Keychain 闭环 + 沙盒扫描）',
    requiredFiles: [
      'ios/ShareExtension/ShareExtensionEntrypoint.swift',
      'ios/ShareExtension/Core/OutboundURLSecurityValidator.swift',
      'ios/ShareExtension/Core/NWConnectionPinnedTransport.swift',
      'ios/ShareExtension/Core/BoundedHTTPTransport.swift',
      'ios/ShareExtension/Core/DeterministicDOMExtractor.swift',
      'ios/ShareExtension/Core/ShareExtensionGrabCoordinator.swift',
      'ios/IngestKit/InboxConsumerCoordinator.swift',
      'ios/IngestKit/OnDemandWebKitExtractor.swift',
      'ios/IngestKit/OnDemandWebKitExtractor+SandboxAudit.swift',
      'ios/IngestKit/SystemWebKitContainer.swift',
      'ios/IngestKit/VideoChapterPipeline.swift',
      'ios/Tests/IngestKitTests/SSRFAndBoundedTransportTests.swift',
      'ios/Tests/IngestKitTests/EphemeralWebKitCookieVaultTests.swift'
    ],
    verifyCmd: 'make lint-redlines && make test-ios'
  },
  {
    id: 'F3',
    side: '前端 (iOS)',
    name: '流式滑动窗口、离线翻译与统一混音引擎 (AudioEngine)',
    status: '已收敛交付（iOS 18 离线翻译 + 低水位续拉 + 暂停超时主动断流）',
    requiredFiles: [
      'ios/App/AudioEngine/RegionalSecurityAndAuth.swift',
      'ios/App/AudioEngine/RequestHmacSigner.swift',
      'ios/App/AudioEngine/SseStreamingOrchestrationClient.swift',
      'ios/App/AudioEngine/IntegrityAssertionGate.swift',
      'ios/App/AudioEngine/EncryptedAudioCacheStore.swift',
      'ios/App/AudioEngine/AudioMixerPipeline.swift',
      'ios/App/AudioEngine/LocalReadingCoordinator.swift',
      'ios/App/AudioEngine/SystemLocalTextTranslator.swift',
      'ios/App/AudioEngine/PlaybackEngine.swift',
      'ios/App/AudioEngine/PlaybackEngine+SlidingWindow.swift',
      'ios/Tests/AudioEngineTests/SlidingWindowAndOfflineTranslationTests.swift'
    ],
    verifyCmd: 'make test-ios'
  },
  {
    id: 'F4',
    side: '前端 (iOS)',
    name: '双独立安装包隔离、额度说明与备案界面 (AppShell / Features)',
    status: '已收敛交付（iOS 18.0+ CN/Intl 双 Bundle ID + 国区零 Firebase）',
    requiredFiles: [
      'ios/Config/Base.xcconfig',
      'ios/Config/CN.xcconfig',
      'ios/Config/Intl.xcconfig',
      'ios/App/AppShell/Diagnostics/RegionBundleProfile.swift',
      'ios/App/Features/Quota/QuotaUsageGuideView.swift',
      'ios/App/Features/Settings/ModelFilingDisclosureView.swift',
      'ios/Tests/FeaturesTests/RegionBundleIsolationTests.swift',
      'ios/Tests/FeaturesTests/QuotaGuideAndFilingViewTests.swift',
      'scripts/verify-ios-cn-binary.sh'
    ],
    verifyCmd: 'bash scripts/verify-ios-cn-binary.sh && make test-ios'
  },
  {
    id: 'B1',
    side: '后端 (TS)',
    name: '跨端契约、纯净网关、统一毫点账本与双域存储 (@pcr/contracts & @pcr/server)',
    status: '已收敛交付（零 /v2/ops 路由 + 按需滑动窗口 + 每用户 DEK 密码学擦除）',
    requiredFiles: [
      'packages/canonical-spec/src/index.ts',
      'packages/contracts/src/index.ts',
      'packages/config-schema/src/index.ts',
      'apps/server/src/entry/bff.ts',
      'apps/server/src/modules/quota/index.ts',
      'apps/server/src/modules/stream-coordinator/index.ts',
      'apps/server/src/modules/erasure/index.ts',
      'apps/server/src/platform/index.ts',
      'apps/server/tests/bff-zero-ops-routes.test.ts',
      'apps/server/tests/quota-unified-pool.test.ts',
      'apps/server/tests/stream-window-backpressure.test.ts',
      'apps/server/tests/component/storage-and-erasure.component.test.ts'
    ],
    verifyCmd: 'pnpm --filter @pcr/server test'
  },
  {
    id: 'B2',
    side: '后端 (TS)',
    name: '同进程编排、模型调用基座与在线流式门禁 (@pcr/server/editorial & substrates)',
    status: '已收敛交付（ZDR 零 userId 越界 + 对冲 TTS + 单遍声学限幅）',
    requiredFiles: [
      'apps/server/src/pipeline.ts',
      'apps/server/src/ops-ports.ts',
      'apps/server/src/modules/editorial/index.ts',
      'apps/server/src/modules/llm-substrate/index.ts',
      'apps/server/src/modules/tts-substrate/index.ts',
      'apps/server/tests/editorial-parity.test.ts',
      'apps/server/tests/sanity-guard-adversarial.test.ts',
      'apps/server/tests/audio-postproc-ffmpeg.test.ts',
      'apps/server/tests/zdr-redline.test.ts'
    ],
    verifyCmd: 'pnpm --filter @pcr/server test'
  },
  {
    id: 'B3',
    side: '管理端 (TS)',
    name: '受限管理端进程与区域管理前端 (@pcr/server/admin-api & @pcr/admin-web)',
    status: '已收敛交付（Passkey 重验 + admin_limited 列级禁读 + 验签灰度与运维闭环）',
    requiredFiles: [
      'packages/ui/src/index.ts',
      'apps/server/src/entry/admin-api.ts',
      'apps/server/src/entry/admin-ops-routes.ts',
      'apps/server/src/modules/admin/index.ts',
      'apps/server/src/modules/config-release/index.ts',
      'apps/server/src/modules/runtime-flags/index.ts',
      'apps/server/src/modules/ops-closure/index.ts',
      'apps/server/tests/component/admin-rbac-and-passkey.component.test.ts',
      'apps/server/tests/component/ops-closure-and-release.component.test.ts',
      'apps/admin-web/src/App.tsx'
    ],
    verifyCmd: 'pnpm --filter @pcr/admin-web test && pnpm --filter @pcr/admin-web build'
  },
  {
    id: 'TB',
    side: '研发台架',
    name: '分层研发测试台架与门禁证明签发 (@pcr/testbench-runner & @pcr/testbench-web)',
    status: '已收敛交付（local/staging 严格分级 + JWS 门禁证明 + 预算硬熔断）',
    requiredFiles: [
      'apps/testbench/runner/src/main.ts',
      'apps/testbench/runner/src/cli.ts',
      'apps/testbench/runner/src/env-policy.ts',
      'apps/testbench/runner/src/attestation-signer.ts',
      'apps/testbench/web/src/App.tsx',
      'evals/gates.yaml',
      'evals/suites.yaml'
    ],
    verifyCmd: 'make lint-testbench && make testbench-gates'
  },
  {
    id: 'E2E',
    side: '跨端门禁',
    name: '全链路黄金基准评测与 FFmpeg 物理声学检测',
    status: '已收敛验证通过 (full-e2e)',
    requiredFiles: [
      'docs/system_module_inventory.md',
      'eval/fixtures/golden_suite.json',
      'eval/verify_acoustics_ffmpeg.mjs',
      'eval/run_eval.mjs'
    ],
    verifyCmd: 'node --experimental-transform-types --no-warnings eval/run_eval.mjs'
  }
];

const DEPRECATED_ARTIFACTS = [
  'backend-bff',
  'backend-orchestrator',
  'backend-bff/python',
  'eval/verify_python_bff_stream.py',
  'admin-console',
  'tools/workbench'
];

const SPEC_CONVERGENCE_CHECKS = [
  {
    file: 'docs/superpowers/plans/2026-11-25-python-bff-migration.md',
    mustContain: ['已废弃', '2026-11-26-fullstack-architecture-convergence-plan.md'],
    mustNotContain: []
  },
  {
    file: 'docs/sdd.md',
    mustContain: [
      'v2.9.0',
      'iOS 18.0+',
      'com.pcr.app.cn',
      'com.pcr.app',
      'uint32_be',
      'charge_shared_cache_hit',
      '物理移除 /v2/ops/* 路由',
      'server_text_sha256',
      'audio_codec_profile'
    ],
    mustNotContain: [
      'iOS 16.0+',
      'FastAPI（内部双向 mTLS gRPC',
      '实时流式快轨',
      '后台异步归档慢轨',
      'OpsExtendedOrchestrationPort',
      'PCR_ENABLE_OPS_ROUTES === "1"'
    ]
  },
  {
    file: 'docs/backend_system_design.md',
    mustContain: [
      'v1.2.0',
      '物理移除全部 `/v2/ops/*` 路由',
      'testbench-runner',
      'PipelineHooks',
      'charge_shared_cache_hit',
      'controller_epoch',
      'demand_revision',
      'server_text_sha256',
      'AAC (.m4a)'
    ],
    mustNotContain: [
      'OpsExtendedOrchestrationPort',
      'PCR_ENABLE_OPS_ROUTES === "1"',
      'FastAPI（内部双向 mTLS gRPC',
      '实时流式快轨',
      '后台异步归档慢轨'
    ]
  },
  {
    file: 'docs/admin_sdd.md',
    mustContain: [
      'v1.2.0',
      'admin-api',
      'admin_limited',
      'packages/ui',
      'Ed25519',
      'Passkey',
      'require_maker_checker',
      'tts_hedged_extra_cost',
      'support_code',
      'cache-denylist'
    ],
    mustNotContain: [
      'OpsExtendedOrchestrationPort',
      'PCR_ENABLE_OPS_ROUTES === "1"',
      'FastAPI（内部双向 mTLS gRPC'
    ]
  },
  {
    file: 'docs/deployment_and_docker_spec.md',
    mustContain: [
      'v1.2.0',
      '物理不包含任何 `/v2/ops/*` 路由注册',
      'testbench-runner',
      'admin-api',
      'admin_limited',
      'com.pcr.app.cn'
    ],
    mustNotContain: [
      'OpsExtendedOrchestrationPort',
      'PCR_ENABLE_OPS_ROUTES === "1"',
      'FastAPI（内部双向 mTLS gRPC',
      '离线响度归一化慢轨'
    ]
  },
  {
    file: '.github/workflows/ci.yml',
    mustContain: [],
    mustNotContain: ['backend-bff/python']
  }
];

function checkDeprecatedArtifacts() {
  console.log('\n=== 废弃过渡产物清理校验 ===');
  let ok = true;
  for (const rel of DEPRECATED_ARTIFACTS) {
    if (fs.existsSync(path.join(ROOT, rel))) {
      console.error(`[FAIL] [DEPRECATED_ARTIFACT_PRESENT] ${rel} MUST NOT exist.`);
      ok = false;
    } else {
      console.log(`[PASS] Deprecated artifact absent: ${rel}`);
    }
  }
  return ok;
}

function checkSpecConvergence() {
  console.log('\n=== 权威规格收敛基线校验 ===');
  let ok = true;
  for (const rule of SPEC_CONVERGENCE_CHECKS) {
    const full = path.join(ROOT, rule.file);
    if (!fs.existsSync(full)) {
      console.error(`[FAIL] [SPEC_MISSING] ${rule.file}`);
      ok = false;
      continue;
    }
    const content = fs.readFileSync(full, 'utf8');
    const missingTokens = rule.mustContain.filter((token) => !content.includes(token));
    const forbiddenTokens = rule.mustNotContain.filter((token) => content.includes(token));
    if (missingTokens.length > 0 || forbiddenTokens.length > 0) {
      ok = false;
      console.error(`[FAIL] [SPEC_DRIFT] ${rule.file}`);
      for (const t of missingTokens) console.error(`       Missing required baseline marker: ${t}`);
      for (const t of forbiddenTokens) console.error(`       Contains deprecated baseline marker: ${t}`);
    } else {
      console.log(`[PASS] Spec converged: ${rule.file}`);
    }
  }
  return ok;
}

function runCmd(label, cmd, args, cwd = ROOT) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
    maxBuffer: 32 * 1024 * 1024
  });
  const ok = res.status === 0;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}`);
  if (!ok) {
    console.error(`${res.stdout || ''}\n${res.stderr || ''}`);
  }
  return ok;
}

let allOk = true;

console.log('=== Post&Comments Reader 系统模块开发全景盘点 ===');
console.log('详细依赖拓扑、三级功能拆分与验收标准见: docs/system_module_inventory.md\n');

for (const mod of MODULES) {
  const missing = mod.requiredFiles.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
  const presentCount = mod.requiredFiles.length - missing.length;
  const diskOk = missing.length === 0;
  if (!diskOk) allOk = false;

  console.log(
    `[${mod.id}] ${mod.side} | ${mod.name}\n` +
      `     状态: ${mod.status} | 关键文件核验: ${presentCount}/${mod.requiredFiles.length}${diskOk ? '' : ' (缺失!)'}\n` +
      `     验证入口: ${mod.verifyCmd}`
  );
  if (!diskOk) {
    for (const m of missing) console.error(`     [MISSING] ${m}`);
  }
}

allOk = checkDeprecatedArtifacts() && allOk;
allOk = checkSpecConvergence() && allOk;

console.log('\n=== 契约与红线即时快检 ===');
allOk = runCmd('Contracts & Architecture Redlines', process.execPath, ['scripts/lint-redlines.mjs']) && allOk;

if (runChecks) {
  console.log('\n=== 统一服务端、管理端、测试台架与全链路联调核验 (--run-checks) ===');
  allOk = runCmd('Converged Server Suite', 'pnpm', ['--filter', '@pcr/server', 'test'], ROOT) && allOk;
  allOk = runCmd('Converged Admin Web Suite', 'pnpm', ['--filter', '@pcr/admin-web', 'test'], ROOT) && allOk;
  allOk = runCmd('Testbench Runner Suite', 'pnpm', ['--filter', '@pcr/testbench-runner', 'test'], ROOT) && allOk;
  allOk =
    runCmd('Golden Evaluation Full-E2E', process.execPath, [
      '--experimental-transform-types',
      '--no-warnings',
      'eval/run_eval.mjs'
    ]) && allOk;
  if (withIos) {
    allOk = runCmd('iOS Simulator Build & Tests', 'node', ['scripts/harness/run-gate.mjs', '--suite', 'ios']) && allOk;
  }
} else {
  console.log(
    '\n提示: 运行 `node scripts/verify-module-inventory.mjs --run-checks` 可即时重跑服务端与 full-e2e 联调，或运行 `make harness-verify` 执行全仓验收。'
  );
}

if (!allOk) {
  process.exit(1);
}
