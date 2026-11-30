/**
 * Hype Meter & Client-Side Voice + Beat-Alignment Scoring.
 *
 * Combines:
 *  - Voice keyword hit ratio + fast-reaction bonus (Web Speech API)
 *  - Real-time vocal onset beat alignment % (Web Audio API RMS vs BPM grid <= 85ms)
 *  - Fallback beat-only mode when SpeechRecognition is unavailable (e.g. Firefox)
 *
 * Preserves full backward compatibility with legacy duration/hit/timing calls.
 */

export const HYPE_TIERS = [
  { min: 0, key: 'warmingUp', label: 'Warming Up', blurb: 'The room is still quiet. Run it back.' },
  { min: 25, key: 'gettingWarm', label: 'Getting Warm', blurb: 'You found the pocket. Keep pushing.' },
  { min: 45, key: 'hype', label: 'Hype', blurb: 'Solid flow over the beat. That landed.' },
  { min: 65, key: 'onFire', label: 'On Fire', blurb: 'The crowd is with you. No slowing down.' },
  { min: 82, key: 'legend', label: 'Legend', blurb: 'Bar after bar. That was a performance.' },
];

export function getHypeTier(score) {
  let tier = HYPE_TIERS[0];
  for (const candidate of HYPE_TIERS) {
    if (score >= candidate.min) tier = candidate;
  }
  return tier;
}

/**
 * The legacy point budget (adds up to exactly 100).
 */
export const SCORE_WEIGHTS = {
  duration: 40, // how much of the allotted time was used
  hits: 30, // how many of the shown words got a reaction
  timing: 18, // how many of those hits landed on the beat
  completion: 8, // the session ran to the end
  recording: 4, // a take was actually captured
};

/**
 * The highest score a practice run can reach.
 */
export const PRACTICE_SCORE_CAP = 81;

/**
 * Voice + Beat-Alignment composite score (0..100):
 *  - Full voice mode (Chrome/Edge):
 *      55% keyword hit rate via Web Speech API
 *    + 10% fast-reaction bonus (spoken promptly around target beat)
 *    + 35% real-time vocal beat alignment % (Web Audio RMS onsets <= 85ms)
 *  - Beat-only fallback mode (Firefox / no Web Speech API):
 *      75% real-time vocal beat alignment %
 *    + 25% vocal activity / round completion
 */
export function computeVoiceCompositeScore({
  wordsShown = 0,
  wordsHit = 0,
  reactionBonusRatio = 0,
  onBeatRatio = 0,
  vocalOnsets = 0,
  speechSupported = true,
  durationRatio = 1,
}) {
  const safeHitRatio = wordsShown > 0 ? Math.max(0, Math.min(1, wordsHit / wordsShown)) : 0;
  const safeReaction = Math.max(0, Math.min(1, reactionBonusRatio || 0));
  const safeOnBeat = Math.max(0, Math.min(1, onBeatRatio || 0));
  const safeDur = Math.max(0, Math.min(1, durationRatio || 0));

  if (!speechSupported) {
    // Beat-only fallback (Firefox / webview without SpeechRecognition)
    const activityRatio = Math.min(1, vocalOnsets / Math.max(4, wordsShown || 8));
    const rawFallback = safeOnBeat * 75 + activityRatio * safeDur * 25;
    return Math.max(0, Math.min(100, Math.round(rawFallback)));
  }

  const rawVoice = safeHitRatio * 55 + safeReaction * 10 + safeOnBeat * 35;
  return Math.max(0, Math.min(100, Math.round(rawVoice)));
}

/**
 * @param {object} params
 * @param {number} params.durationSeconds  How long the performer actually freestyled.
 * @param {number} params.targetSeconds     The session length they chose.
 * @param {number} params.wordsShown        How many prompt words appeared.
 * @param {number} params.wordsHit          How many of those were caught via voice.
 * @param {number} [params.timingRatio]     What share of hits / vocal onsets landed on beat (0..1).
 * @param {number} [params.reactionBonusRatio] Average fast-reaction score for spoken hits (0..1).
 * @param {number} [params.vocalOnsets]     Total vocal onsets detected by Web Audio API.
 * @param {boolean} [params.voiceScored]    True when scored by the live voice + Web Audio engine.
 * @param {boolean} [params.speechSupported] True when Web Speech API was active.
 * @param {boolean} params.completed        True if the session ran to the end.
 * @param {boolean} params.practiceMode     True if no recording was captured.
 */
export function computeHypeScore({
  durationSeconds,
  targetSeconds,
  wordsShown,
  wordsHit,
  timingRatio = 0,
  reactionBonusRatio = 0,
  vocalOnsets = 0,
  voiceScored = false,
  speechSupported = true,
  completed,
  practiceMode = false,
}) {
  const safeTarget = Math.max(1, targetSeconds);
  const safeDuration = Math.max(0, durationSeconds);
  const durationRatio = Math.min(1, safeDuration / safeTarget);
  const hitRatio = wordsShown > 0 ? Math.min(1, wordsHit / wordsShown) : 0;
  const safeTimingRatio = Math.max(0, Math.min(1, timingRatio || 0));

  let score;

  if (voiceScored) {
    score = computeVoiceCompositeScore({
      wordsShown,
      wordsHit,
      reactionBonusRatio,
      onBeatRatio: safeTimingRatio,
      vocalOnsets,
      speechSupported,
      durationRatio,
    });
  } else {
    const raw =
      durationRatio * SCORE_WEIGHTS.duration +
      hitRatio * SCORE_WEIGHTS.hits +
      safeTimingRatio * SCORE_WEIGHTS.timing +
      (completed ? SCORE_WEIGHTS.completion : 0) +
      (practiceMode ? 0 : SCORE_WEIGHTS.recording);
    score = Math.round(raw);
  }

  if (practiceMode) score = Math.min(score, PRACTICE_SCORE_CAP);
  score = Math.max(0, Math.min(100, score));

  return {
    score,
    durationRatio,
    hitRatio,
    timingRatio: safeTimingRatio,
    completed,
    practiceMode,
  };
}

/** Builds the compact share payload encoded in the share link. */
export function buildSharePayload(result) {
  return {
    s: result.score,
    d: Math.round(result.durationSeconds),
    w: result.wordsHit,
    t: result.wordsShown,
    b: result.beatId ?? '',
    c: result.completed ? 1 : 0,
    p: result.perfectHits ?? 0,
  };
}

/** Compact, URL-safe encoding of a share payload. */
export function encodeSharePayload(payload) {
  const json = JSON.stringify(payload);
  return btoa(unescape(encodeURIComponent(json)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function decodeSharePayload(encoded) {
  try {
    const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const json = decodeURIComponent(escape(atob(padded)));
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}
