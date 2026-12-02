import { describe, expect, it } from 'vitest';
import { CLEAN_GAP_DB, MATCH_DB, blockDb, measuredSlope, nextVolume, noiseDb, shiftVolume, strumLoudness, strumProblem, tooHot } from './loudness';

/** Mean square of a block at this loudness. */
const ms = (db: number) => 10 ** ((db + 0.691) / 10);

describe('loudness of a strum', () => {
  it('reads a block back at its level', () => {
    expect(blockDb(ms(-20))).toBeCloseTo(-20, 6);
  });

  it('leaves out the silence around the strum', () => {
    const blocks = [...Array(10).fill(ms(-60)), ...Array(60).fill(ms(-20)), ...Array(10).fill(ms(-60))];
    const strum = strumLoudness(blocks)!;
    expect(strum.db).toBeCloseTo(-20, 1);
    expect(strum.held).toBeCloseTo(60 / 80, 2);
  });

  it('finds nothing in digital silence', () => {
    expect(strumLoudness(Array(20).fill(0))).toBeUndefined();
  });

  it('turns down a strum too close to the strings alone, or too short', () => {
    const noise = noiseDb(Array(20).fill(ms(-40)));
    expect(noise).toBeCloseTo(-40, 1);
    expect(strumProblem(strumLoudness(Array(40).fill(ms(-35))), noise)).toMatch(/hears your strings/);
    // CLEAN needs 20 dB where a tone needs 12.
    expect(strumProblem(strumLoudness(Array(40).fill(ms(-25))), noise)).toBeUndefined();
    expect(strumProblem(strumLoudness(Array(40).fill(ms(-25))), noise, CLEAN_GAP_DB)).toMatch(/hears your strings/);
    expect(strumProblem(strumLoudness([...Array(10).fill(ms(-15)), ...Array(30).fill(ms(-60))]), -70)).toMatch(/whole measurement/);
    expect(strumProblem(strumLoudness(Array(40).fill(ms(-15))), noise)).toBeUndefined();
  });

  it('wants CLEAN to peak 12 dB under the microphone limit', () => {
    expect(tooHot(0.5)).toBe(true);
    expect(tooHot(0.26)).toBe(true);
    expect(tooHot(0.24)).toBe(false);
    expect(tooHot(0)).toBe(false);
  });
});

describe('channel volume to match the reference', () => {
  /** A pedal whose output rises 4 dB per volume point; the guess below assumes 3. */
  const loudnessAt = (volume: number) => -30 + 4 * volume;

  it('reaches the reference in a few tries', () => {
    const target = loudnessAt(8.5);
    const tries = [{ volume: 6, db: loudnessAt(6) }];
    while (Math.abs(tries[tries.length - 1].db - target) > MATCH_DB && tries.length < 5) {
      const v = nextVolume(tries, target);
      tries.push({ volume: v, db: loudnessAt(v) });
    }
    expect(tries.length).toBeLessThanOrEqual(3);
    expect(tries[tries.length - 1].volume).toBeCloseTo(8.5, 1);
  });

  it('stays between 0 and 10 in 0.1 steps', () => {
    expect(nextVolume([{ volume: 9.5, db: -40 }], -10)).toBe(10);
    expect(nextVolume([{ volume: 1, db: 0 }], -30)).toBe(0);
    expect(nextVolume([{ volume: 7, db: -21 }], -20)).toBe(7.3);
  });

  it('only trusts a slope from tries far enough apart and in a sensible range', () => {
    expect(measuredSlope({ volume: 7, db: -20 }, { volume: 7.1, db: -19 })).toBeUndefined();
    expect(measuredSlope({ volume: 7, db: -20 }, { volume: 8, db: -16 })).toBe(4);
    expect(measuredSlope({ volume: 7, db: -20 }, { volume: 8, db: -21 })).toBeUndefined();
  });

  it('moves channel B by the same points as A', () => {
    expect(shiftVolume(8, 0.6)).toBe(8.6);
    expect(shiftVolume(9.8, 0.6)).toBe(10);
  });
});
