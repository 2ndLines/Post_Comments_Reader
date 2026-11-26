#!/usr/bin/env node
/**
 * System Module Inventory & Dependency Verification Entry (SDD v2.9 / Backend SDD v1.2).
 * Scans actual source/test deliverables for Frontend (iOS) & Backend modules,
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
    status: '核心已完结（系统 Keychain 含内存测试仓）',
    requiredFiles: [
      'ios/SharedKit/Models/DomainModels.swift',
      'ios/SharedKit/Protocols/ServiceProtocols.swift',
      'ios/SharedKit/Security/InboxEnvelopeCrypto.swift',
      'ios/SharedKit/Security/KeychainVault.swift',
      'ios/SharedKit/Storage/EncryptedPostStore.swift',
      'ios/Tests/SharedKitTests/SharedKitTests.swift'
    ],
    verifyCmd: 'IOS_SIM_NAME="iPhone 18 Pro Max" make test-ios'
  },
  {
    id: 'F2',
    side: '前端 (iOS)',
    name: '安全采集、分享抢抓与预处理 (ShareExtensionCore / IngestKit)',
    status: '核心已完结（WebKit/ASR 含端侧测试桩）',
    requiredFiles: [
      'ios/ShareExtension/ShareExtensionEntrypoint.swift',
      'ios/ShareExtension/Core/OutboundURLSecurityValidator.swift',
      'ios/ShareExtension/Core/NWConnectionPinnedTransport.swift',
      'ios/ShareExtension/Core/BoundedHTTPTransport.swift',
      'ios/ShareExtension/Core/DeterministicDOMExtractor.swift',
      'ios/ShareExtension/Core/ShareExtensionGrabCoordinator.swift',
      'ios/IngestKit/InboxConsumerCoordinator.swift',
      'ios/IngestKit/OnDemandWebKitExtractor.swift',
      'ios/IngestKit/VideoChapterPipeline.swift',
      'ios/IngestKit/VoiceActivityDetector.swift',
      'ios/Tests/IngestKitTests/SSRFAndBoundedTransportTests.swift',
      'ios/Tests/IngestKitTests/ShareExtensionGrabCoordinatorTests.swift',
      'ios/Tests/IngestKitTests/InboxConsumerAndWebKitExtractorTests.swift',
      'ios/Tests/IngestKitTests/DOMCleaningAndVideoChapterTests.swift'
    ],
    verifyCmd: 'make lint-redlines && PCR_AGENT_ROLE=ios-ingest make test-ios'
  },
  {
    id: 'F3',
    side: '前端 (iOS)',
    name: '流式核验、混音与盲操隐私引擎 (AudioEngine)',
    status: '核心已完结（系统离线语音与网络传输支持注入测试）',
    requiredFiles: [
      'ios/App/AudioEngine/RegionalSecurityAndAuth.swift',
      'ios/App/AudioEngine/RequestHmacSigner.swift',
      'ios/App/AudioEngine/OnboardingSampleLoader.swift',
      'ios/App/AudioEngine/SseStreamingOrchestrationClient.swift',
      'ios/App/AudioEngine/IntegrityAssertionGate.swift',
      'ios/App/AudioEngine/EncryptedAudioCacheStore.swift',
      'ios/App/AudioEngine/AudioMixerPipeline.swift',
      'ios/App/AudioEngine/AudioAgcAndLimiter.swift',
      'ios/App/AudioEngine/LocalReadingCoordinator.swift',
      'ios/App/AudioEngine/PlaybackEngine.swift',
      'ios/App/AudioEngine/RemoteCommandRouter.swift',
      'ios/App/AudioEngine/BookmarkAndPrivacyGuard.swift',
      'ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift',
      'ios/Tests/AudioEngineTests/IntegrityAndAudioMixerTests.swift',
      'ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift',
      'ios/Tests/AudioEngineTests/AudioEngineEdgeCaseTests.swift'
    ],
    verifyCmd: 'PCR_AGENT_ROLE=ios-audio make test-ios'
  },
  {
    id: 'F4',
    side: '前端 (iOS)',
    name: '可视化界面表现与顶层装配 (Features / ShareExt UI)',
    status: '已实现核心视图与 XCUITest 入口（按 iOS 18.0+ 双 Bundle ID 演进）',
    requiredFiles: [
      'ios/App/AppShell/AppRootView.swift',
      'ios/App/Features/Home/HomeView.swift',
      'ios/App/AppShell/PostCommentsReaderApp.swift'
    ],
    verifyCmd: 'make test-ios-ui'
  },
  {
    id: 'B1',
    side: '后端 (TS)',
    name: '区域 BFF、防套利计量与 PAL 语音网关 (backend-bff)',
    status: '核心已完结（Redis/R2/TTS 当前接本地适配器）',
    requiredFiles: [
      'backend-bff/src/domain/contracts.ts',
      'backend-bff/src/domain/metering.ts',
      'backend-bff/src/domain/voice-assigner.ts',
      'backend-bff/src/ports/index.ts',
      'backend-bff/src/pipeline/security-gate.ts',
      'backend-bff/src/pipeline/hedged-tts.ts',
      'backend-bff/src/pipeline/stream-session.ts',
      'backend-bff/src/pipeline/gdpr-erasure.ts',
      'backend-bff/src/adapters/local/auth-hmac.ts',
      'backend-bff/src/adapters/local/dual-domain-cache.ts',
      'backend-bff/src/adapters/local/http-orchestrator-bridge.ts',
      'backend-bff/src/index.ts',
      'backend-bff/tests/auth-replay-hmac.test.ts',
      'backend-bff/tests/dual-domain-cache.test.ts',
      'backend-bff/tests/hedged-tts-and-sse.test.ts',
      'backend-bff/tests/metering-arbitrage.test.ts',
      'backend-bff/tests/voice-assigner.test.ts'
    ],
    verifyCmd: 'make lint-bff && make test-bff'
  },
  {
    id: 'B2',
    side: '后端 (Py)',
    name: 'AI 安全编排、重排算子与在线门禁 (backend-orchestrator)',
    status: '核心已完结（模型/译制/合规当前接确定性离线适配器）',
    requiredFiles: [
      'backend-orchestrator/src/orchestrator/contracts.py',
      'backend-orchestrator/src/orchestrator/ports.py',
      'backend-orchestrator/src/orchestrator/language_router.py',
      'backend-orchestrator/src/orchestrator/security_boundary.py',
      'backend-orchestrator/src/orchestrator/reranker.py',
      'backend-orchestrator/src/orchestrator/sanity_guard.py',
      'backend-orchestrator/src/orchestrator/pipeline.py',
      'backend-orchestrator/src/orchestrator/offline_adapters.py',
      'backend-orchestrator/src/orchestrator/app.py',
      'backend-orchestrator/tests/test_contracts.py',
      'backend-orchestrator/tests/test_language_and_boundary.py',
      'backend-orchestrator/tests/test_reranker.py',
      'backend-orchestrator/tests/test_sanity_guard.py',
      'backend-orchestrator/tests/test_pipeline_and_api.py'
    ],
    verifyCmd: 'make lint-ai && make test-ai'
  },
  {
    id: 'B3',
    side: '后端 (云适配)',
    name: '多厂商云基础设施路由与分布式适配器',
    status: '部分完成（LLM/TTS 区域隔离路由与 HTTP 协议适配器已完结，Redis/R2/mTLS 待接入）',
    requiredFiles: [
      'backend-bff/src/ports/index.ts',
      'backend-bff/src/adapters/cloud/multi-vendor-tts.ts',
      'backend-bff/tests/multi-vendor-router.test.ts',
      'backend-orchestrator/src/orchestrator/ports.py',
      'backend-orchestrator/src/orchestrator/cloud_adapters.py',
      'backend-orchestrator/tests/test_cloud_router.py',
      'backend-bff/wrangler.jsonc'
    ],
    verifyCmd: 'make test-bff && make test-ai'
  },
  {
    id: 'WB',
    side: '研发台架',
    name: '本地项目进度监控、云路由配置与 macOS 原生调试台架',
    status: '已实现并可本地交互调试',
    requiredFiles: [
      'tools/workbench/server.mjs',
      'tools/workbench/macos-native-bridge.mjs',
      'tools/workbench/macos_translate.swift',
      'tools/workbench/orchestrator_cli_bridge.py',
      'tools/workbench/public/index.html',
      'tools/workbench/public/styles.css',
      'tools/workbench/public/app.js'
    ],
    verifyCmd: 'make workbench'
  },
  {
    id: 'E2E',
    side: '跨端门禁',
    name: '全链路黄金基准评测与 FFmpeg 物理声学检测',
    status: '已实现并验证通过 (full-e2e)',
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
  'backend-bff/python',
  'eval/verify_python_bff_stream.py'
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
    file: 'admin-console/docs/admin_sdd.md',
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
    console.error((res.stdout || '') + '\n' + (res.stderr || ''));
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
  console.log('\n=== 后端与端云联调实时核验 (--run-checks) ===');
  allOk = runCmd('BFF Test Suite', 'pnpm', ['test'], path.join(ROOT, 'backend-bff')) && allOk;
  allOk = runCmd('AI Orchestrator Pytest', 'uv', ['run', 'pytest', '-q'], path.join(ROOT, 'backend-orchestrator')) && allOk;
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
  console.log('\n提示: 运行 `node scripts/verify-module-inventory.mjs --run-checks` 可即时重跑后端与 full-e2e 联调，或运行 `make harness-verify` 执行含 iOS 模拟器的全仓验收。');
}

if (!allOk) {
  process.exit(1);
}
