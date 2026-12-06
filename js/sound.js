// Adapted from Dirigente Movimento's js/xvi-sound.js (https://github.com/sirmmo/dirigente-movimento),
// itself vendored from Binario XVI (https://github.com/sirmmo/binario-xvi, js/sound.js), GPL-3.0-or-later,
// by the same author: the announcement chime (an original three-note bell) and the announcer's voice.
// Changes here: Dutch (Brussels) added to the voices; the doors' beeps and the other sounds are kept, unused.
//
// Sounds made with WebAudio (no recordings); the voice is the browser's speechSynthesis. Both can be
// switched off; neither ever breaks the game.

let ac = null;
let enabled = true;
const audio = () => {
  if (!enabled) return null;
  try {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    return ac;
  } catch { return null; }
};

export function setSound(on) { enabled = on; }
export const soundOn = () => enabled;

function bell(a, freq, at, dur = 1.6, gain = 0.18) {
  const t0 = a.currentTime + at;
  const out = a.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  out.connect(a.destination);
  // A soft bell: the fundamental, a fifth-ish partial and an octave, decaying at their own pace.
  for (const [mul, g] of [[1, 1], [2.01, 0.35], [3.02, 0.12], [4.2, 0.05]]) {
    const o = a.createOscillator(); const og = a.createGain();
    o.type = 'sine'; o.frequency.value = freq * mul;
    og.gain.value = g;
    o.connect(og); og.connect(out);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
}

/** The chime before an announcement: G4, C5, E5, then C5 again, softly. Returns its length in ms. */
export function chime() {
  const a = audio();
  if (!a) return 0;
  bell(a, 392.0, 0.0, 1.4);
  bell(a, 523.25, 0.32, 1.4);
  bell(a, 659.25, 0.64, 1.8);
  bell(a, 523.25, 1.05, 2.2, 0.12);
  return 1700;
}

export function beeps(n = 4) {
  const a = audio();
  if (!a) return;
  for (let i = 0; i < n; i++) {
    const o = a.createOscillator(); const g = a.createGain();
    const t0 = a.currentTime + i * 0.28;
    o.type = 'square'; o.frequency.value = 1180;
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.05, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
    o.connect(g); g.connect(a.destination); o.start(t0); o.stop(t0 + 0.2);
  }
}

export function hiss() {
  const a = audio();
  if (!a) return;
  const len = a.sampleRate * 0.7;
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const s = a.createBufferSource(); const f = a.createBiquadFilter(); const g = a.createGain();
  f.type = 'highpass'; f.frequency.value = 1800; g.gain.value = 0.06;
  s.buffer = buf; s.connect(f); f.connect(g); g.connect(a.destination); s.start();
}

export function ding(rarity = 'common') {
  const a = audio();
  if (!a) return;
  const f = { common: 880, magic: 988, rare: 1175, legendary: 1319 }[rarity] || 880;
  bell(a, f, 0, 0.5, 0.08);
  if (rarity === 'legendary') { bell(a, f * 1.5, 0.12, 0.8, 0.07); bell(a, f * 2, 0.24, 1.0, 0.06); }
}

export function bump() {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator(); const g = a.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(140, a.currentTime); o.frequency.exponentialRampToValueAtTime(70, a.currentTime + 0.08);
  g.gain.setValueAtTime(0.06, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.1);
  o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + 0.12);
}

// ---------------------------------------------------------------------------------------------
// The announcer

let voiceOn = true;
export function setVoice(on) { voiceOn = on; if (!on) try { speechSynthesis.cancel(); } catch { /* none */ } }
export const voiceEnabled = () => voiceOn;

// The voices by language: the speech-synthesis tag, the voice wanted (the country's own first),
// and how a time is read. Italian reads "18:42" "18 e 42"; the other announcers' texts already say
// their times their own way (js/announcer.js).
const VOICES = {
  it: { tag: 'it-IT', want: [/^it[-_]IT/i, /^it/i], prefer: /female|alice|elsa|federica|paola/i },
  en: { tag: 'en-US', want: [/^en[-_]US/i, /^en/i] },
  'en-US': { tag: 'en-US', want: [/^en[-_]US/i, /^en/i] },
  'en-GB': { tag: 'en-GB', want: [/^en[-_]GB/i, /^en[-_](IE|AU|NZ)/i, /^en/i] },
  fr: { tag: 'fr-FR', want: [/^fr[-_]FR/i, /^fr/i] },
  'fr-FR': { tag: 'fr-FR', want: [/^fr[-_]FR/i, /^fr/i] },
  de: { tag: 'de-DE', want: [/^de[-_]DE/i, /^de/i] },
  'de-DE': { tag: 'de-DE', want: [/^de[-_]DE/i, /^de/i] },
  nl: { tag: 'nl-BE', want: [/^nl[-_]BE/i, /^nl/i] },
};

/** The best voice for a language, or null; `none` true when the browser has voices but none of that language. */
export function voiceFor(lang = 'it') {
  const V = VOICES[lang] || VOICES.it;
  try {
    const vs = speechSynthesis.getVoices();
    if (!vs.length) return { voice: null, none: false, tag: V.tag };
    for (const re of V.want) {
      const of = vs.filter((v) => re.test(v.lang));
      if (of.length) return { voice: (V.prefer && of.find((v) => V.prefer.test(v.name))) || of[0], none: false, tag: V.tag };
    }
    return { voice: null, none: true, tag: V.tag };
  } catch { return { voice: null, none: true, tag: V.tag }; }
}

/**
 * Speaks an announcement (after the chime) in `lang`: 'it' (the default), 'en' (New York), 'en-GB'
 * (London), 'fr' (Paris), 'de' (Berlin). When the browser has voices but none for the language, it
 * stays silent rather than read French with an Italian voice: the subtitles say it. Returns false
 * then.
 */
export function announce(text, delayMs = 0, lang = 'it') {
  if (!voiceOn || !('speechSynthesis' in window)) return false;
  const { voice, none, tag } = voiceFor(lang);
  if (none) return false;
  const spoken = lang === 'it' ? text.replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => (m === '00' ? `${h}` : `${h} e ${Number(m)}`)) : text;
  setTimeout(() => {
    try {
      const u = new SpeechSynthesisUtterance(spoken);
      u.lang = tag;
      if (voice) u.voice = voice;
      u.rate = 0.92; u.pitch = 1.0;
      speechSynthesis.speak(u);
    } catch { /* no voice */ }
  }, delayMs);
  return true;
}
