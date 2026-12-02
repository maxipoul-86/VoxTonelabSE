// The tones bundled in tones/: each one must load cleanly, and all-tones.json must match the files.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXP1_TARGET, applyRecipe, type ToneRecipe } from './recipe';
import { UNUSED_EFFECTS } from '../ai/schema';

const files = readdirSync('tones')
  .filter((f) => f.endsWith('.json') && f !== 'all-tones.json')
  .sort();
const load = (f: string): ToneRecipe[] => JSON.parse(readFileSync(`tones/${f}`, 'utf8')).recipes;

describe('bundled tones', () => {
  it.each(files)('%s loads without adjustments, EXP 1 on volume, starting on channel A', (f) => {
    for (const r of load(f)) {
      expect(applyRecipe(r.pedal).warnings).toEqual([]);
      expect(r.pedal.exp1).toBe(EXP1_TARGET);
      expect(r.pedal.activeChannel).toBe('A');
      expect(r.pedal.name).toMatch(/^[A-Z0-9 '/&!-]{1,8}$/);
    }
  });

  it('have unique ids and program names', () => {
    const all = files.flatMap(load);
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
    expect(new Set(all.map((r) => `${r.guitarId ?? ''}|${r.pedal.name}`)).size).toBe(all.length);
  });

  it('Telecaster tones on the humbuckers are about 1 point quieter on the pedal, as they are louder than split coils', () => {
    const tele = files.flatMap(load).filter((r) => (r.guitarId ?? 'tele') === 'tele' && r.guitar.kind !== 'piezo');
    const avg = (coils: string) => {
      const v = tele.filter((r) => 'coils' in r.guitar && r.guitar.coils === coils).flatMap((r) => [r.pedal.channelA.volume, r.pedal.channelB!.volume]);
      return v.reduce((s, x) => s + x, 0) / v.length;
    };
    expect(avg('single') - avg('humbucker')).toBeGreaterThanOrEqual(0.75);
  });

  it('play the rhythm on A and the lead on B (solo, fills, licks, riffs, melody), choruses included on A', () => {
    const b = (r: ToneRecipe) => (r.request.part ?? '').split('/').slice(1).join('/');
    const notLead = files.flatMap(load).filter((r) => !/solo|lead|fill|lick|intro|riff|m[ée]lod|break/i.test(b(r)) || /refrain|chorus/i.test(b(r)));
    expect(notLead.map((r) => `${r.pedal.name}: ${r.request.part}`)).toEqual([]);
  });

  it('never use the ACOUSTIC effect, which distorts on this rig', () => {
    expect(files.flatMap(load).filter((r) => UNUSED_EFFECTS.includes(r.pedal.pedal.type ?? '')).map((r) => r.pedal.name)).toEqual([]);
  });

  it('all-tones.json is up to date (npm run tones)', () => {
    const bundled = JSON.parse(readFileSync('tones/all-tones.json', 'utf8')).recipes;
    expect(bundled).toEqual(files.flatMap(load));
  });
});
