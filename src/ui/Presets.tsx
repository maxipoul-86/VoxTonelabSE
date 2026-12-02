// Generic sounds one tap away on the Pedal screen, for songs played without a backing track.

import { store, useStore } from './store';
import { activeGuitar } from '../ai/guitar';
import { presetKey, presetsFor } from '../tonelab/presets';

/**
 * A row above the pedal; with side, a column to its left, shown on large screens instead of the row (see styles.css);
 * with compact, a grid of big buttons for the compact view.
 */
export function PresetBar({ side = false, compact = false }: { side?: boolean; compact?: boolean }) {
  const settings = useStore((s) => s.settings);
  const current = useStore((s) => s.recipe?.id);
  const guitar = activeGuitar(settings);
  const edits = settings.presetEdits ?? {};
  const presets = presetsFor(guitar, edits);
  if (!presets.length) return null;
  const edited = (id: string) => !!edits[presetKey(guitar.id, id)];
  return (
    <div className={compact ? 'preset-bar preset-compact' : side ? 'preset-bar preset-side' : 'preset-bar preset-row'} role="group" aria-label="Quick presets">
      {!compact && <span className="dim small">Quick presets</span>}
      {presets.map((r) => (
        <button
          key={r.id}
          type="button"
          className={r.id === current ? 'btn preset current' : 'btn preset'}
          aria-pressed={r.id === current}
          title={edited(r.id) ? `${r.request.song} · your version` : r.request.song}
          onClick={() => void store.loadRecipe(r)}
        >
          {r.pedal.name}
          {edited(r.id) && <span className="preset-edited" aria-label="your version" />}
        </button>
      ))}
      {current && edited(current) && (
        <button type="button" className="btn small" onClick={() => store.restorePreset(current)}>
          Restore original
        </button>
      )}
    </div>
  );
}
