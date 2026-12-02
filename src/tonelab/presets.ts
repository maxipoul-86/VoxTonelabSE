// Generic sounds for playing without a backing track: one tap on the Pedal screen, and the tone a gig falls back to
// when a track has none. They ship with the app (presets.json) and stay out of the Library.
// "Save my version" on a preset replaces it for that guitar (settings.presetEdits); "Restore original" brings it back.

import data from './presets.json';
import { recipeGuitarId, type ToneRecipe } from './recipe';
import { FIRST_GUITAR_ID, GODIN_ACOUSTICASTER, type GuitarProfile } from '../ai/guitar';

export const PRESETS = data.recipes as unknown as ToneRecipe[];

/** presetKey(guitar id, preset id) -> the player's version of that preset (same id as the preset). */
export type PresetEdits = Record<string, ToneRecipe>;

export const presetKey = (guitarId: string, presetId: string) => `${guitarId}|${presetId}`;

export const isPreset = (id: string | undefined) => PRESETS.some((r) => r.id === id);

/** The presets for this guitar, with the player's versions in place; a guitar added in Settings gets those of the bundled guitar of its kind. */
export function presetsFor(guitar: GuitarProfile, edits: PresetEdits = {}): ToneRecipe[] {
  const own = PRESETS.filter((r) => recipeGuitarId(r) === guitar.id);
  const like = guitar.kind === 'piezo' ? GODIN_ACOUSTICASTER.id : FIRST_GUITAR_ID;
  const base = own.length ? own : PRESETS.filter((r) => recipeGuitarId(r) === like);
  return base.map((r) => edits[presetKey(guitar.id, r.id)] ?? r);
}

/** The tone to load when a gig track has none: the chosen preset, the clean one by default, or none ("" = keep the current sound). */
export function noMatchTone(guitar: GuitarProfile, choice: Record<string, string> = {}, edits: PresetEdits = {}): ToneRecipe | undefined {
  const presets = presetsFor(guitar, edits);
  const id = choice[guitar.id];
  if (id === '') return undefined;
  return presets.find((r) => r.id === id) ?? presets[0];
}
