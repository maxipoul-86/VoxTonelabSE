import { describe, expect, it } from 'vitest';
import { EXP1_TARGET, applyRecipe, levelKey } from './recipe';
import { PRESETS, isPreset, noMatchTone, presetKey, presetsFor } from './presets';
import { DEFAULT_GUITAR, GODIN_ACOUSTICASTER, blankGuitar } from '../ai/guitar';
import { UNUSED_EFFECTS } from '../ai/schema';

describe('quick presets', () => {
  it.each(PRESETS.map((r) => [r.id, r] as const))('%s loads without adjustments, EXP 1 on volume, starting on channel A', (_, r) => {
    expect(applyRecipe(r.pedal).warnings).toEqual([]);
    expect(r.pedal.exp1).toBe(EXP1_TARGET);
    expect(r.pedal.activeChannel).toBe('A');
    expect(r.pedal.name).toMatch(/^[A-Z0-9 '/&!-]{1,8}$/);
    expect(UNUSED_EFFECTS).not.toContain(r.pedal.pedal.type);
  });

  it('come in the same styles for each guitar, clean first', () => {
    const styles = (g: Parameters<typeof presetsFor>[0]) => presetsFor(g).map((r) => r.id.split('-')[1]);
    expect(styles(DEFAULT_GUITAR)).toEqual(['clean', 'country', 'newcountry', 'rock', 'folk']);
    expect(styles(GODIN_ACOUSTICASTER)).toEqual(styles(DEFAULT_GUITAR));
    expect(presetsFor(blankGuitar('piezo', 'other'))).toEqual(presetsFor(GODIN_ACOUSTICASTER));
  });

  it('a track with no tone gets the clean preset unless another one, or none, is chosen', () => {
    expect(noMatchTone(DEFAULT_GUITAR)?.id).toBe('preset-clean-tele');
    expect(noMatchTone(DEFAULT_GUITAR, { tele: 'preset-folk-tele' })?.id).toBe('preset-folk-tele');
    expect(noMatchTone(DEFAULT_GUITAR, { tele: '' })).toBeUndefined();
  });

  it('Level match tells a changed CLEAN from the same one', () => {
    const clean = presetsFor(DEFAULT_GUITAR)[0];
    const louder = { ...clean, pedal: { ...clean.pedal, channelA: { ...clean.pedal.channelA, volume: clean.pedal.channelA.volume + 0.5 } } };
    expect(levelKey({ ...clean, createdAt: 'later', levelMatch: { at: 'now', clean: 'x' } })).toBe(levelKey(clean));
    expect(levelKey(louder)).not.toBe(levelKey(clean));
  });

  it("the player's version replaces a preset for that guitar only, in the bar and as the gig fallback", () => {
    const clean = presetsFor(DEFAULT_GUITAR)[0];
    const mine = { ...clean, source: 'edited' as const, pedal: { ...clean.pedal, name: 'MY CLEAN' } };
    const edits = { [presetKey(DEFAULT_GUITAR.id, clean.id)]: mine };
    expect(isPreset(clean.id)).toBe(true);
    expect(presetsFor(DEFAULT_GUITAR, edits)[0]).toBe(mine);
    expect(presetsFor(DEFAULT_GUITAR, edits).slice(1)).toEqual(presetsFor(DEFAULT_GUITAR).slice(1));
    expect(noMatchTone(DEFAULT_GUITAR, {}, edits)).toBe(mine);
    const other = blankGuitar('split', 'other');
    expect(presetsFor(other, edits)[0]).toBe(clean);
  });
});
