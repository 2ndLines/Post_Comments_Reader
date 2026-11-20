#!/usr/bin/env node
/**
 * Physical Acoustic Verification Gate (PRD v2.5 Section 8.3 & SDD v2.6 Section 6.3).
 * Uses host FFmpeg (`ebur128=framelog=verbose:peak=true` and `silencedetect`) on
 * synthesized multi-segment waveforms and real-time limiter chains to verify:
 *  - Integrated loudness: target_loudness_lufs (-16.0 LUFS, tolerance +-1.0 LU)
 *  - True peak ceiling:   <= max_true_peak_dbtp (-1.0 dBTP) across summary and per-frame FTPK
 *  - Pause cadence scale: pause_turn_ms (200 ms), pause_topic_ms (350 ms), pause_narrative_ms (550 ms)
 *  - Acoustic injection cap: continuous silence <= t_sil_max_ms (1200 ms)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EVAL_DIR, '..');
const DEFAULT_PARAMS_PATH = path.join(REPO_ROOT, 'contracts/runtime_params.default.json');

export function loadSynthesisParams(paramsPath = DEFAULT_PARAMS_PATH) {
  const raw = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));
  return raw.synthesis;
}

function runFfmpeg(args) {
  const res = spawnSync('ffmpeg', ['-hide_banner', ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  if (res.error) {
    throw new Error(`Failed to invoke ffmpeg: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const tail = combined.split('\n').filter(Boolean).slice(-25).join('\n');
    throw new Error(`ffmpeg exited with code ${res.status}:\n${tail}`);
  }
  return combined;
}

export function parseEbur128Output(rawLog) {
  const ftpkValuesDbtp = [];
  const frameLineRegex = /FTPK:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g;
  for (const match of rawLog.matchAll(frameLineRegex)) {
    ftpkValuesDbtp.push(Number.parseFloat(match[1]));
  }

  const summaryIdx = rawLog.lastIndexOf('Summary:');
  if (summaryIdx < 0) {
    throw new Error('FFmpeg ebur128 output missing Summary block');
  }
  const summarySection = rawLog.slice(summaryIdx);
  const integratedMatch = summarySection.match(/Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const peakMatch = summarySection.match(/True peak:\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);
  if (!integratedMatch || !peakMatch) {
    throw new Error(`Unable to parse ebur128 Summary metrics:\n${summarySection}`);
  }

  const integratedLufs = Number.parseFloat(integratedMatch[1]);
  const summaryTruePeakDbtp = Number.parseFloat(peakMatch[1]);
  const maxFrameTruePeakDbtp =
    ftpkValuesDbtp.length > 0 ? Math.max(...ftpkValuesDbtp) : summaryTruePeakDbtp;

  return {
    integratedLufs,
    summaryTruePeakDbtp,
    maxFrameTruePeakDbtp,
    frameSampleCount: ftpkValuesDbtp.length
  };
}

export function parseSilenceDetectOutput(rawLog) {
  const silences = [];
  const regex = /silence_end:\s*(-?\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(-?\d+(?:\.\d+)?)/g;
  for (const match of rawLog.matchAll(regex)) {
    const endSec = Number.parseFloat(match[1]);
    const durationSec = Number.parseFloat(match[2]);
    silences.push({
      startMs: Math.round((endSec - durationSec) * 1000 * 100) / 100,
      endMs: Math.round(endSec * 1000 * 100) / 100,
      durationMs: Math.round(durationSec * 1000 * 100) / 100
    });
  }
  return silences;
}

export function measureAudioWithFfmpeg(audioPath) {
  const rawLog = runFfmpeg([
    '-loglevel',
    'verbose',
    '-i',
    audioPath,
    '-lavfi',
    'ebur128=framelog=verbose:peak=true,silencedetect=noise=-50dB:d=0.100',
    '-f',
    'null',
    '-'
  ]);
  return {
    loudness: parseEbur128Output(rawLog),
    silences: parseSilenceDetectOutput(rawLog)
  };
}

function assertLoudnessAndPeak(metrics, targetLufs, toleranceLu, maxTruePeakDbtp, label) {
  const deltaLu = Math.abs(metrics.integratedLufs - targetLufs);
  if (deltaLu > toleranceLu) {
    throw new Error(
      `[${label}] Integrated loudness ${metrics.integratedLufs.toFixed(2)} LUFS outside ${targetLufs.toFixed(1)} +- ${toleranceLu.toFixed(1)} LU`
    );
  }
  if (metrics.summaryTruePeakDbtp > maxTruePeakDbtp) {
    throw new Error(
      `[${label}] Summary true peak ${metrics.summaryTruePeakDbtp.toFixed(2)} dBTP exceeds ceiling ${maxTruePeakDbtp.toFixed(1)} dBTP`
    );
  }
  if (metrics.maxFrameTruePeakDbtp > maxTruePeakDbtp) {
    throw new Error(
      `[${label}] Frame FTPK ${metrics.maxFrameTruePeakDbtp.toFixed(2)} dBTP exceeds ceiling ${maxTruePeakDbtp.toFixed(1)} dBTP`
    );
  }
  if (metrics.frameSampleCount === 0) {
    throw new Error(`[${label}] Expected ebur128 framelog=verbose frame telemetry, got 0 samples`);
  }
}

function buildRawMultiPauseSpeechFilterGraph(synthesisParams) {
  const pauseTurnSec = (synthesisParams.pause_turn_ms / 1000).toFixed(3);
  const pauseTopicSec = (synthesisParams.pause_topic_ms / 1000).toFixed(3);
  const pauseNarrativeSec = (synthesisParams.pause_narrative_ms / 1000).toFixed(3);

  return [
    'sine=frequency=220:duration=0.800:sample_rate=48000,volume=-22dB[u0];',
    `anullsrc=r=48000:cl=mono:d=${pauseTurnSec}[p_turn];`,
    'sine=frequency=330:duration=0.800:sample_rate=48000,volume=-12dB[u1];',
    `anullsrc=r=48000:cl=mono:d=${pauseTopicSec}[p_topic];`,
    'sine=frequency=440:duration=0.800:sample_rate=48000,volume=-18dB[u2];',
    `anullsrc=r=48000:cl=mono:d=${pauseNarrativeSec}[p_narr];`,
    'sine=frequency=523.25:duration=0.800:sample_rate=48000,volume=-10dB[u3];',
    '[u0][p_turn][u1][p_topic][u2][p_narr][u3]concat=n=7:v=0:a=1,aresample=48000'
  ].join('');
}

function measureLoudnormPass1(rawWavPath, targetLufs, maxTruePeakDbtp) {
  const log = runFfmpeg([
    '-i',
    rawWavPath,
    '-af',
    `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=7:print_format=json`,
    '-f',
    'null',
    '-'
  ]);
  const jsonMatch = log.match(/\{\s*"input_i"\s*:[\s\S]*?\}/);
  if (!jsonMatch) {
    throw new Error(`Unable to parse loudnorm pass-1 JSON:\n${log}`);
  }
  return JSON.parse(jsonMatch[0]);
}

function normalizeDualPass(rawWavPath, outWavPath, targetLufs, maxTruePeakDbtp) {
  const stats = measureLoudnormPass1(rawWavPath, targetLufs, maxTruePeakDbtp);
  const linearCeiling = Math.pow(10, maxTruePeakDbtp / 20).toFixed(6);
  const af = [
    `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=7`,
    `measured_I=${stats.input_i}`,
    `measured_LRA=${stats.input_lra}`,
    `measured_TP=${stats.input_tp}`,
    `measured_thresh=${stats.input_thresh}`,
    `offset=${stats.target_offset}`,
    'linear=true'
  ].join(':');
  runFfmpeg([
    '-y',
    '-i',
    rawWavPath,
    '-af',
    `${af},aresample=48000,alimiter=limit=${linearCeiling}:attack=5:release=50:level=disabled`,
    '-c:a',
    'pcm_s16le',
    outWavPath
  ]);
  return stats;
}

function buildSinglePassAgcLimiterFilterGraph(targetLufs, maxTruePeakDbtp) {
  // Simulates hot -0.2 dBFS transient burst + mid speech through single-pass loudness + -1 dBTP peak limiter
  const linearCeiling = Math.pow(10, maxTruePeakDbtp / 20).toFixed(6);
  return [
    'sine=frequency=350:duration=1.200:sample_rate=48000,volume=-18dB[speech_a];',
    'sine=frequency=1000:duration=0.400:sample_rate=48000,volume=-0.2dB[hot_burst];',
    'sine=frequency=440:duration=1.200:sample_rate=48000,volume=-15dB[speech_b];',
    '[speech_a][hot_burst][speech_b]concat=n=3:v=0:a=1,',
    `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=7,aresample=48000,`,
    `alimiter=limit=${linearCeiling}:attack=5:release=50:level=disabled`
  ].join('');
}

function buildTransientPeakLimiterFilterGraph(maxTruePeakDbtp) {
  // FFmpeg sine defaults to -18 dBFS; +2 dB yields ~ -16 LUFS steady speech-level signal,
  // while +20.5 dB creates an over-limit +2.5 dBFS transient spike that alimiter must clamp <= -1.0 dBTP.
  const linearCeiling = Math.pow(10, maxTruePeakDbtp / 20).toFixed(6);
  return [
    'sine=frequency=1000:duration=1.000:sample_rate=48000,volume=+2dB[steady_a];',
    'sine=frequency=1200:duration=0.050:sample_rate=48000,volume=+20.5dB[spike];',
    'sine=frequency=1000:duration=1.000:sample_rate=48000,volume=+2dB[steady_b];',
    '[steady_a][spike][steady_b]concat=n=3:v=0:a=1,aresample=48000,',
    `alimiter=limit=${linearCeiling}:attack=1:release=50:level=disabled`
  ].join('');
}

export function runAcousticVerificationSuite(options = {}) {
  const params = loadSynthesisParams(options.paramsPath ?? DEFAULT_PARAMS_PATH);
  const toleranceLu = options.loudnessToleranceLu ?? 1.0;
  const pauseToleranceMs = options.pauseToleranceMs ?? 15.0;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr-acoustics-'));

  try {
    // 1. Synthesize multi-utterance stream with 200ms / 350ms / 550ms pauses and apply dual-pass -16 LUFS normalization
    const rawArchiveWavPath = path.join(tmpDir, 'archive_raw.wav');
    const archiveWavPath = path.join(tmpDir, 'archive_cadence.wav');
    runFfmpeg([
      '-y',
      '-lavfi',
      buildRawMultiPauseSpeechFilterGraph(params),
      '-c:a',
      'pcm_s16le',
      rawArchiveWavPath
    ]);
    normalizeDualPass(
      rawArchiveWavPath,
      archiveWavPath,
      params.target_loudness_lufs,
      params.max_true_peak_dbtp
    );
    const archiveMeasured = measureAudioWithFfmpeg(archiveWavPath);
    assertLoudnessAndPeak(
      archiveMeasured.loudness,
      params.target_loudness_lufs,
      toleranceLu,
      params.max_true_peak_dbtp,
      'archive_cadence'
    );

    const expectedPausesMs = [
      params.pause_turn_ms,
      params.pause_topic_ms,
      params.pause_narrative_ms
    ];
    if (archiveMeasured.silences.length !== expectedPausesMs.length) {
      throw new Error(
        `[archive_cadence] Expected ${expectedPausesMs.length} pause segments (${expectedPausesMs.join('/')} ms), detected ${archiveMeasured.silences.length}: ${JSON.stringify(archiveMeasured.silences)}`
      );
    }

    const pauseDeviationsMs = [];
    for (let i = 0; i < expectedPausesMs.length; i += 1) {
      const targetMs = expectedPausesMs[i];
      const measuredMs = archiveMeasured.silences[i].durationMs;
      const errMs = Math.abs(measuredMs - targetMs);
      pauseDeviationsMs.push({ targetMs, measuredMs, errMs: Math.round(errMs * 100) / 100 });
      if (errMs > pauseToleranceMs) {
        throw new Error(
          `[archive_cadence] Pause #${i + 1} measured ${measuredMs} ms vs target ${targetMs} ms (error ${errMs} ms > ${pauseToleranceMs} ms)`
        );
      }
      if (measuredMs > params.t_sil_max_ms) {
        throw new Error(
          `[archive_cadence] Pause #${i + 1} (${measuredMs} ms) violates t_sil_max_ms (${params.t_sil_max_ms} ms)`
        );
      }
    }

    // 2. Verify real-time single-pass AGC + Master Peak Limiter clamps hot transient <= -1.0 dBTP
    const limiterWavPath = path.join(tmpDir, 'single_pass_limiter.wav');
    runFfmpeg([
      '-y',
      '-lavfi',
      buildSinglePassAgcLimiterFilterGraph(params.target_loudness_lufs, params.max_true_peak_dbtp),
      '-c:a',
      'pcm_s16le',
      limiterWavPath
    ]);
    const limiterMeasured = measureAudioWithFfmpeg(limiterWavPath);
    assertLoudnessAndPeak(
      limiterMeasured.loudness,
      params.target_loudness_lufs,
      toleranceLu,
      params.max_true_peak_dbtp,
      'single_pass_limiter'
    );

    // 3. Verify Master Peak Limiter hard-clamps an actual +2.5 dBFS transient spike to <= -1.0 dBTP
    const spikeWavPath = path.join(tmpDir, 'transient_peak_limiter.wav');
    runFfmpeg([
      '-y',
      '-lavfi',
      buildTransientPeakLimiterFilterGraph(params.max_true_peak_dbtp),
      '-c:a',
      'pcm_f32le',
      spikeWavPath
    ]);
    const spikeMeasured = measureAudioWithFfmpeg(spikeWavPath);
    assertLoudnessAndPeak(
      spikeMeasured.loudness,
      params.target_loudness_lufs,
      toleranceLu,
      params.max_true_peak_dbtp,
      'transient_peak_limiter'
    );

    return {
      ok: true,
      targets: {
        targetLoudnessLufs: params.target_loudness_lufs,
        loudnessToleranceLu: toleranceLu,
        maxTruePeakDbtp: params.max_true_peak_dbtp,
        expectedPausesMs,
        pauseToleranceMs,
        tSilMaxMs: params.t_sil_max_ms
      },
      archiveCadence: {
        ...archiveMeasured.loudness,
        pauses: pauseDeviationsMs
      },
      singlePassLimiter: limiterMeasured.loudness,
      transientPeakLimiter: spikeMeasured.loudness
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const fileFlagIdx = process.argv.indexOf('--file');
  if (fileFlagIdx >= 0) {
    const targetPath = process.argv[fileFlagIdx + 1];
    if (!targetPath || !fs.existsSync(targetPath)) {
      console.error(`Missing or non-existent audio file: ${targetPath ?? '(empty)'}`);
      process.exit(1);
    }
    const params = loadSynthesisParams();
    const measured = measureAudioWithFfmpeg(targetPath);
    assertLoudnessAndPeak(
      measured.loudness,
      params.target_loudness_lufs,
      1.0,
      params.max_true_peak_dbtp,
      path.basename(targetPath)
    );
    for (const s of measured.silences) {
      if (s.durationMs > params.t_sil_max_ms) {
        throw new Error(
          `Continuous silence ${s.durationMs} ms exceeds t_sil_max_ms (${params.t_sil_max_ms} ms)`
        );
      }
    }
    console.log(JSON.stringify({ ok: true, file: targetPath, measured }, null, 2));
  } else {
    const report = runAcousticVerificationSuite();
    console.log(JSON.stringify(report, null, 2));
  }
}
