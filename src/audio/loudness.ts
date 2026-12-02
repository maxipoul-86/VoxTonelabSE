// Level match: how loud a strum is through the tablet's microphone, and the channel volume that brings a tone
// to the reference (the CLEAN preset). Pure functions so they can be tested without a browser; meter.ts feeds them.
// The microphone isn't calibrated, so loudness is only compared within one soundcheck, never shown as an absolute level.

/** A block's loudness in dB from its mean square (K-weighted, as ITU-R BS.1770 does). */
export const blockDb = (meanSquare: number) => -0.691 + 10 * Math.log10(Math.max(meanSquare, 1e-12));

const meanDb = (blocks: number[]) => blockDb(blocks.reduce((a, b) => a + b, 0) / blocks.length);

/** What the microphone hears without the PA (the strings strummed with the guitar's volume at 0, and the room): the plain average. */
export const noiseDb = (blocks: number[]) => (blocks.length ? meanDb(blocks) : -120);

/**
 * Loudness of a strum, with BS.1770 gating (-70 dB, then 10 dB under the ungated average) so the silence before
 * and after it doesn't count. Also the share of blocks that passed, to tell a short strum from a held one.
 */
export function strumLoudness(blocks: number[]): { db: number; held: number } | undefined {
  const audible = blocks.filter((ms) => blockDb(ms) > -70);
  if (!audible.length) return undefined;
  const gate = meanDb(audible) - 10;
  const kept = audible.filter((ms) => blockDb(ms) > gate);
  return { db: meanDb(kept), held: kept.length / blocks.length };
}

/** A tone's strum must be this much louder than the strings alone: 12 dB adds at most 0.3 dB to the reading. */
export const TONE_GAP_DB = 12;
/** CLEAN needs more: the tones start below it until they're matched, and they must stay clear of the strings too. */
export const CLEAN_GAP_DB = 20;

export const NOISE_ADVICE = 'Bring the tablet closer to the speaker (about 1 m in front) and further from your guitar, or raise the PA a little.';

/** Why a strum can't be used, or undefined when it can. Clipping is handled by the caller (CLEAN: too hot; a tone: turn it down). */
export function strumProblem(strum: ReturnType<typeof strumLoudness>, noise: number, gap = TONE_GAP_DB): string | undefined {
  if (!strum || strum.db - noise < gap) return `The microphone hears your strings almost as much as the PA. ${NOISE_ADVICE}`;
  if (strum.held < 0.5) return 'Keep strumming for the whole measurement.';
  return undefined;
}

/**
 * Room CLEAN must leave under the microphone's limit: tones can start this many dB louder than CLEAN before
 * they're matched, and a phone microphone squashes loud sound well before it clips, so it would read them too low.
 */
export const HEADROOM_DB = 12;

/** CLEAN's strum peaks too close to the microphone's limit (peak: highest sample, 1 = full scale). */
export const tooHot = (peak: number) => 20 * Math.log10(Math.max(peak, 1e-6)) > -HEADROOM_DB;

/** Volume points down for a tone that clipped the microphone: its level can't be read, only that it's far too loud. */
export const TOO_LOUD_STEP = 2;

/** Within this many dB of the reference, a tone counts as matched (a strum is never played exactly the same twice). */
export const MATCH_DB = 1;
/** dB per point of channel volume before a tone was measured twice; the pedal's taper isn't documented. */
export const DEFAULT_SLOPE = 3;
/** dB per point of gain, the second step when the volume is at 10: the amp compresses as it drives, so it moves less. */
export const GAIN_SLOPE = 1.5;

export interface Try {
  /** The knob being set on channel A, 0-10: the volume, or the gain once the volume is at 10. */
  volume: number;
  /** Measured loudness, dB. */
  db: number;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const clampVolume = (x: number) => Math.min(10, Math.max(0, round1(x)));

/** dB per volume point between two tries, when they are far enough apart to tell. */
export function measuredSlope(a: Try, b: Try): number | undefined {
  const dv = b.volume - a.volume;
  if (Math.abs(dv) < 0.3) return undefined;
  const slope = (b.db - a.db) / dv;
  return slope >= 0.5 && slope <= 12 ? slope : undefined;
}

/** The channel volume to try next to land on target: from the last two tries when they tell the taper, otherwise from slope. */
export function nextVolume(tries: Try[], target: number, slope = DEFAULT_SLOPE): number {
  const last = tries[tries.length - 1];
  const s = (tries.length > 1 && measuredSlope(tries[tries.length - 2], last)) || slope;
  return clampVolume(last.volume + (target - last.db) / s);
}

/** Channel B follows A by the same number of points, so a lead boost stays a boost. */
export const shiftVolume = (volume: number, by: number) => clampVolume(volume + by);
