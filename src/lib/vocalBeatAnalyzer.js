import { VOCAL_ON_BEAT_MS, deltaFromNearestBeatGridMs } from './beatGrid';
import { stopStream } from './permissions';

/**
 * Real-time Vocal Onset & Beat-Alignment Analyzer (0ms latency via Web Audio API).
 *
 * Connects a microphone `MediaStream` into a dedicated:
 *   `AudioContext -> MediaStreamAudioSourceNode -> AnalyserNode`
 * and samples `getByteTimeDomainData` inside `requestAnimationFrame` to compute
 * live RMS vocal volume.
 *
 * Whenever RMS rises above an adaptive speech threshold after a brief dip/silence,
 * records a `vocalOnsetTime` from the beat clock and computes its `delta` (ms)
 * against the nearest beat (1, 2, 3, 4) or half-beat (1.5, 2.5, 3.5, 4.5).
 * If `delta <= 85ms`, the onset is scored as **On-beat**.
 *
 * Guaranteed cleanup on `stop()`:
 *  - cancels `requestAnimationFrame`
 *  - disconnects audio nodes
 *  - closes the `AudioContext`
 *  - stops all `MediaStreamTrack`s if this analyzer acquired its own mic stream
 */

const MIN_RMS_THRESHOLD = 0.036;
const MIN_ONSET_GAP_MS = 135;

export function createVocalBeatAnalyzer({
  bpm = 0,
  bar1Offset = 0,
  getAudioTime,
  isScoringWindowActive,
  onOnset,
  onStatusChange,
} = {}) {
  let audioCtx = null;
  let sourceNode = null;
  let analyserNode = null;
  let ownedStream = null;
  let rafId = null;
  let running = false;

  const stats = {
    totalOnsets: 0,
    onBeatOnsets: 0,
    onBeatRatio: 0,
    deltaSumMs: 0,
    avgDeltaMs: 0,
    lastDeltaMs: null,
    lastOnBeat: false,
    currentRms: 0,
  };

  let noiseFloor = 0.012;
  let wasAboveThreshold = false;
  let lastOnsetWallMs = 0;

  const resetStats = () => {
    stats.totalOnsets = 0;
    stats.onBeatOnsets = 0;
    stats.onBeatRatio = 0;
    stats.deltaSumMs = 0;
    stats.avgDeltaMs = 0;
    stats.lastDeltaMs = null;
    stats.lastOnBeat = false;
    stats.currentRms = 0;
    noiseFloor = 0.012;
    wasAboveThreshold = false;
    lastOnsetWallMs = 0;
  };

  const stop = () => {
    running = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // ignore
      }
      sourceNode = null;
    }
    if (analyserNode) {
      try {
        analyserNode.disconnect();
      } catch {
        // ignore
      }
      analyserNode = null;
    }
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = null;
      try {
        ctx.close();
      } catch {
        // ignore
      }
    }
    if (ownedStream) {
      stopStream(ownedStream);
      ownedStream = null;
    }
    onStatusChange?.('idle');
  };

  /**
   * Starts analyzing vocal RMS onsets from `existingStream` (if provided) or
   * requests a lightweight audio-only mic stream via `getUserMedia`.
   */
  const start = async (existingStream = null) => {
    stop();
    resetStats();

    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      onStatusChange?.('unsupported');
      return false;
    }

    let stream = existingStream;
    let owns = false;

    if (!stream || stream.getAudioTracks().filter((t) => t.readyState === 'live').length === 0) {
      if (!navigator.mediaDevices?.getUserMedia) {
        onStatusChange?.('unsupported');
        return false;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: false,
          },
          video: false,
        });
        owns = true;
      } catch {
        onStatusChange?.('denied');
        return false;
      }
    }

    try {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);

      audioCtx = ctx;
      sourceNode = source;
      analyserNode = analyser;
      ownedStream = owns ? stream : null;
      running = true;
      onStatusChange?.('active');

      const timeData = new Uint8Array(analyser.fftSize);

      const tick = (now) => {
        if (!running || !analyserNode) return;
        rafId = requestAnimationFrame(tick);

        analyserNode.getByteTimeDomainData(timeData);

        // Compute normalized RMS amplitude (0..1)
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          const centered = (timeData[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        stats.currentRms = rms;

        // Slowly adapt ambient noise floor when below speech level
        const activeThreshold = Math.max(MIN_RMS_THRESHOLD, Math.min(0.14, noiseFloor * 2.5));
        const releaseThreshold = activeThreshold * 0.62;

        if (rms < activeThreshold) {
          noiseFloor = noiseFloor * 0.985 + rms * 0.015;
          if (rms < releaseThreshold) {
            wasAboveThreshold = false;
          }
          return;
        }

        // Rising-edge onset after a short silence/dip gap
        if (!wasAboveThreshold && now - lastOnsetWallMs >= MIN_ONSET_GAP_MS) {
          wasAboveThreshold = true;
          lastOnsetWallMs = now;

          if (isScoringWindowActive && !isScoringWindowActive()) {
            return;
          }

          const rawTime = typeof getAudioTime === 'function' ? getAudioTime() : 0;
          const vocalOnsetTime = Math.max(0, rawTime - (bar1Offset || 0));
          const deltaMs = bpm > 0 ? deltaFromNearestBeatGridMs(vocalOnsetTime, bpm) : Infinity;
          const onBeat = deltaMs <= VOCAL_ON_BEAT_MS;

          stats.totalOnsets += 1;
          if (onBeat) stats.onBeatOnsets += 1;
          if (Number.isFinite(deltaMs)) {
            stats.deltaSumMs += deltaMs;
            stats.avgDeltaMs = Math.round(stats.deltaSumMs / stats.totalOnsets);
          }
          stats.onBeatRatio = stats.totalOnsets > 0 ? stats.onBeatOnsets / stats.totalOnsets : 0;
          stats.lastDeltaMs = Number.isFinite(deltaMs) ? Math.round(deltaMs) : null;
          stats.lastOnBeat = onBeat;

          onOnset?.({
            vocalOnsetTime,
            deltaMs: stats.lastDeltaMs,
            onBeat,
            rms,
            totalOnsets: stats.totalOnsets,
            onBeatOnsets: stats.onBeatOnsets,
            onBeatRatio: stats.onBeatRatio,
          });
        }
      };

      rafId = requestAnimationFrame(tick);
      return true;
    } catch {
      if (owns) stopStream(stream);
      stop();
      onStatusChange?.('error');
      return false;
    }
  };

  return {
    start,
    stop,
    getStats: () => ({ ...stats }),
  };
}
