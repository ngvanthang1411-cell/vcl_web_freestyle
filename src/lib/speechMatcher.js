/**
 * Client-side Vietnamese Speech Recognition scorer (100% free Web Speech API).
 *
 * Features:
 *  - Checks browser compatibility (`SpeechRecognition || webkitSpeechRecognition`
 *    and `navigator.mediaDevices.getUserMedia`).
 *  - Configured with `lang = 'vi-VN'`, `continuous = true`, `interimResults = true`.
 *  - Matches keywords immediately on `interimResults` (zero wait for `isFinal`).
 *  - 2-tier Vietnamese Fuzzy Match:
 *      + Tier 1: Exact normalized match with Vietnamese accents/diacritics.
 *      + Tier 2: Accent-stripped (diacritic-free) match to handle fast-rap tone
 *        misrecognition by browser speech engines.
 *  - Auto-restarts immediately in `recognition.onend` while `isRecording` is active
 *    to defeat the browser's ~60s idle cutoff.
 */

export function isSpeechRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function isMicCaptureSupported() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

/**
 * Checks full voice-scoring compatibility:
 *  - 'full':      Web Speech API + Mic (Chrome / Edge)
 *  - 'beat-only': Mic works, no Web Speech API (Firefox / Safari / WebView fallback)
 *  - 'none':      No mic access available
 */
export function checkVoiceScoringSupport() {
  const speechSupported = isSpeechRecognitionSupported();
  const micSupported = isMicCaptureSupported();
  let mode = 'none';
  if (speechSupported && micSupported) mode = 'full';
  else if (micSupported) mode = 'beat-only';
  return { speechSupported, micSupported, mode };
}

/** Normalizes Vietnamese/English text: lowercase, strip punctuation, collapse spaces. */
export function normalizeSpeechText(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .toLowerCase()
    .normalize('NFC')
    .replace(/[.,!?;:'"“”‘’()[\]{}\-_/\\~`@#$%^&*+=<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strips Vietnamese diacritics (including đ -> d) for Tier-2 fuzzy matching. */
export function stripVietnameseDiacritics(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * 2-tier Vietnamese Fuzzy Match:
 *  - Tier 1: exact normalized word/phrase match WITH diacritics.
 *  - Tier 2: normalized word/phrase match WITHOUT diacritics (for fast rap).
 *
 * @returns {{ matched: boolean, tier: 0 | 1 | 2 }}
 */
export function matchTranscriptWord(transcript, targetWord) {
  const normSpeech = normalizeSpeechText(transcript);
  const normTarget = normalizeSpeechText(targetWord);
  if (!normSpeech || !normTarget) return { matched: false, tier: 0 };

  // Tier 1: Exact Vietnamese accented match on word boundaries
  if (` ${normSpeech} `.includes(` ${normTarget} `)) {
    return { matched: true, tier: 1 };
  }

  // Tier 2: Accent-stripped Vietnamese fuzzy match on word boundaries
  const plainSpeech = stripVietnameseDiacritics(normSpeech);
  const plainTarget = stripVietnameseDiacritics(normTarget);
  if (plainTarget && ` ${plainSpeech} `.includes(` ${plainTarget} `)) {
    return { matched: true, tier: 2 };
  }

  return { matched: false, tier: 0 };
}

/** Boolean convenience wrapper around `matchTranscriptWord`. */
export function doesTranscriptMatchWord(transcript, targetWord) {
  return matchTranscriptWord(transcript, targetWord).matched;
}

/**
 * Official VCL machine score:
 *   hits / total * 10, rounded to 1 decimal place, max 10.0.
 */
export function calculateMachineScore(hits, total) {
  if (!total || total <= 0) return 0;
  const clampedHits = Math.max(0, Math.min(total, hits || 0));
  return Math.min(10, Math.round((clampedHits / total) * 100) / 10);
}

/**
 * Creates a continuous Web Speech API tracker that:
 *  - Fires `onTranscript` immediately on `interimResults` (no wait for `isFinal`).
 *  - Auto-restarts immediately in `onend` while `isRecording` is true (bypasses 60s cap).
 *  - Cleans up completely on `stop()`.
 */
export function createSpeechTracker({ lang = 'vi-VN', onTranscript, onStatusChange }) {
  if (!isSpeechRecognitionSupported()) {
    onStatusChange?.('unsupported');
    return {
      supported: false,
      start: () => false,
      stop: () => {},
    };
  }

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let isRecording = false;
  let retryTimer = null;

  const buildAndStart = () => {
    if (!isRecording) return;
    try {
      const rec = new SpeechRec();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      rec.onstart = () => {
        if (!isRecording) {
          try {
            rec.stop();
          } catch {
            // ignore
          }
          return;
        }
        onStatusChange?.('listening');
      };

      rec.onresult = (event) => {
        if (!isRecording) return;
        let interimCombined = '';
        let finalCombined = '';
        let hasFinal = false;

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          const isFinal = Boolean(res.isFinal);
          if (isFinal) hasFinal = true;

          // Collect top alternatives to maximize fast-rap recall on interim results
          const altCount = Math.min(res.length, 2);
          for (let alt = 0; alt < altCount; alt += 1) {
            const piece = res[alt]?.transcript || '';
            if (!piece) continue;
            if (isFinal) finalCombined += ` ${piece}`;
            else interimCombined += ` ${piece}`;
          }
        }

        const liveText = `${finalCombined} ${interimCombined}`.trim();
        if (liveText) {
          onTranscript?.(liveText, {
            isFinal: hasFinal && !interimCombined.trim(),
            interim: interimCombined.trim(),
            final: finalCombined.trim(),
          });
        }
      };

      rec.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          isRecording = false;
          onStatusChange?.('denied');
        } else if (event.error === 'audio-capture') {
          onStatusChange?.('error');
        }
        // 'no-speech', 'network', 'aborted' will cleanly auto-restart in onend
      };

      rec.onend = () => {
        if (!isRecording) {
          onStatusChange?.('idle');
          return;
        }
        // Immediate auto-restart to seamlessly overcome the browser's 60s timeout
        try {
          rec.start();
        } catch {
          // If the same instance cannot restart immediately, spawn a fresh instance
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => {
            if (isRecording) buildAndStart();
          }, 80);
        }
      };

      recognition = rec;
      rec.start();
    } catch {
      if (isRecording) {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          if (isRecording) buildAndStart();
        }, 160);
      } else {
        onStatusChange?.('error');
      }
    }
  };

  return {
    supported: true,
    start: () => {
      if (isRecording) return true;
      isRecording = true;
      buildAndStart();
      return true;
    },
    stop: () => {
      isRecording = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (recognition) {
        const current = recognition;
        recognition = null;
        current.onstart = null;
        current.onresult = null;
        current.onerror = null;
        current.onend = null;
        try {
          current.stop();
        } catch {
          try {
            current.abort();
          } catch {
            // already stopped
          }
        }
      }
      onStatusChange?.('idle');
    },
  };
}
