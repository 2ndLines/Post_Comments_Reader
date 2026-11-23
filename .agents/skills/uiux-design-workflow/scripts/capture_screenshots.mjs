#!/usr/bin/env node
/**
 * Zero-dependency headless Chrome CDP screenshot helper for UI/UX verification.
 * Uses native Node WebSocket + Emulation.setDeviceMetricsOverride so narrow mobile
 * viewports (e.g. 375x812) render at exact CSS pixel dimensions without OS window clamping.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const args = {
    url: '',
    outDir: '',
    presets: ['default'],
    prefix: 'ui',
    size: '1280,960',
    waitMs: 350,
    chrome: ''
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    switch (flag) {
      case '--url':
        args.url = next ?? '';
        i += 1;
        break;
      case '--out-dir':
        args.outDir = next ?? '';
        i += 1;
        break;
      case '--presets':
        args.presets = (next ?? 'default')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        i += 1;
        break;
      case '--prefix':
        args.prefix = next ?? 'ui';
        i += 1;
        break;
      case '--size':
        args.size = next ?? '1280,960';
        i += 1;
        break;
      case '--wait-ms':
        args.waitMs = Math.max(100, Number.parseInt(next ?? '350', 10) || 350);
        i += 1;
        break;
      case '--chrome':
        args.chrome = next ?? '';
        i += 1;
        break;
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
    }
  }
  return args;
}

function printUsage() {
  console.log(
    [
      'Usage: node capture_screenshots.mjs --url <url> --out-dir <dir> [options]',
      'Options:',
      '  --presets <a,b,c>   Comma-separated preset names (default: "default")',
      '  --prefix <name>     Output filename prefix (default: "ui")',
      '  --size <W,H>        Viewport size in CSS pixels (default: "1280,960")',
      '  --wait-ms <ms>      Settle wait after load in ms (default: 350)',
      '  --chrome <path>     Explicit Chrome/Chromium binary path'
    ].join('\n')
  );
}

function resolveChromeBinary(explicitPath) {
  if (explicitPath) {
    if (fs.existsSync(explicitPath)) return explicitPath;
    throw new Error(`Specified Chrome binary not found: ${explicitPath}`);
  }

  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [cmd], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {
      // continue searching
    }
  }

  throw new Error(
    'Headless Chrome/Chromium binary not found. Install Chrome or pass --chrome <binary_path>.'
  );
}

function parseViewportSize(sizeRaw) {
  const [wStr, hStr] = sizeRaw.split(',');
  const width = Math.max(280, Number.parseInt(wStr ?? '1280', 10) || 1280);
  const height = Math.max(320, Number.parseInt(hStr ?? '960', 10) || 960);
  return { width, height, mobile: width < 500 };
}

function buildTargetUrl(baseUrl, preset) {
  if (preset === 'default') return baseUrl;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}preset=${encodeURIComponent(preset)}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function launchChromeWithCdp(chromeBin, userDataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--hide-scrollbars',
        '--allow-file-access-from-files',
        `--user-data-dir=${userDataDir}`,
        '--remote-debugging-port=0',
        'about:blank'
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    let stderrBuf = '';
    const timeout = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr: ${stderrBuf}`));
    }, 10000);

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match?.[1]) {
        clearTimeout(timeout);
        resolve({ proc, wsEndpoint: match[1] });
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (e) => reject(e), { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          resolve(msg.result);
        }
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.url || !args.outDir) {
    printUsage();
    process.exit(1);
  }

  const chromeBin = resolveChromeBinary(args.chrome);
  const viewport = parseViewportSize(args.size);
  const outDirAbs = path.resolve(args.outDir);
  fs.mkdirSync(outDirAbs, { recursive: true });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-uiux-shot-'));
  const { proc, wsEndpoint } = await launchChromeWithCdp(chromeBin, userDataDir);
  const cdp = new CdpSession(wsEndpoint);

  try {
    await cdp.connect();
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', {
      targetId,
      flatten: true
    });

    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 2,
        mobile: viewport.mobile
      },
      sessionId
    );

    const results = [];

    for (const preset of args.presets) {
      const safePreset = preset.replace(/[^a-zA-Z0-9_-]/g, '_');
      const outFile = path.join(outDirAbs, `${args.prefix}_${safePreset}.png`);
      const targetUrl = buildTargetUrl(args.url, preset);

      await cdp.send('Page.navigate', { url: targetUrl }, sessionId);
      await sleep(args.waitMs);

      const { data } = await cdp.send(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: false },
        sessionId
      );
      const buf = Buffer.from(data, 'base64');
      fs.writeFileSync(outFile, buf);

      results.push({
        preset,
        url: targetUrl,
        viewport: `${viewport.width}x${viewport.height}`,
        file: outFile,
        size_bytes: buf.byteLength
      });
    }

    const manifestPath = path.join(outDirAbs, `${args.prefix}_manifest.json`);
    fs.writeFileSync(
      manifestPath,
      `${JSON.stringify({ captured_at: new Date().toISOString(), items: results }, null, 2)}\n`,
      'utf8'
    );

    console.log(`Captured ${results.length} screenshot(s). Manifest: ${manifestPath}`);
  } finally {
    cdp.close();
    await new Promise((resolve) => {
      proc.once('close', () => resolve());
      proc.kill('SIGKILL');
      setTimeout(resolve, 500);
    });
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // OS helper lock cleanup best-effort
    }
  }
}

main().catch((err) => {
  console.error(`[capture_screenshots] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
