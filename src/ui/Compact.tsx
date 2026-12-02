// The compact view: the quick presets and the gig's playlist, for a small window (split screen or pop-up view
// next to the tabs app, or the phone). The full app is one tap away.

import { useEffect, useMemo, useRef, useState } from 'react';
import { store, useStore } from './store';
import { PresetBar } from './Presets';
import { activeGuitar } from '../ai/guitar';
import { playlistRows, playlistTracks } from '../gig/playlist';

/** Windows this small get the compact view unless the player chose otherwise. */
export const SMALL_WINDOW = '(max-height: 640px), (max-width: 520px)';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const update = () => setMatches(m.matches);
    update();
    m.addEventListener('change', update);
    return () => m.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/** onFull: back to the full app, on this screen ("midi" to connect, "gig" to open a playlist). */
export function CompactView({ onFull }: { onFull: (tab?: 'midi' | 'gig') => void }) {
  const settings = useStore((s) => s.settings);
  const recipe = useStore((s) => s.recipe);
  const conn = useStore((s) => s.conn);
  const items = useStore((s) => s.library);
  const guitar = activeGuitar(settings);
  const { playlist, trackLinks, guitars } = settings;
  const rows = useMemo(
    () => (playlist ? playlistRows(playlistTracks(playlist.entries), items, [guitar.id], trackLinks) : []),
    [playlist, items, guitar.id, trackLinks],
  );
  const current = useRef<HTMLLIElement>(null);
  // Braces: newer Chrome returns a Promise from scrollIntoView, which React would take for a cleanup function.
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [recipe?.id]);
  const connected = conn.status === 'connected';
  const title = recipe ? [recipe.request.song, recipe.request.artist].filter(Boolean).join(' — ') : 'No tone loaded';

  return (
    <div className="compact">
      <header className="compact-head">
        {connected ? (
          <span className="dot connected" aria-label="connected" title={conn.name} />
        ) : (
          <button className="btn small" type="button" onClick={() => onFull('midi')}>
            <span className={`dot ${conn.status}`} /> Connect
          </button>
        )}
        <span className="lcd small">{recipe?.pedal.name ?? '—'}</span>
        <span className="compact-title" title={title}>
          {title}
        </span>
        {guitars.length > 1 && (
          <select className="picker small compact-guitar" aria-label="Guitar" value={guitar.id} onChange={(e) => store.setActiveGuitar(e.target.value)}>
            {guitars.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}
        <button className="btn small" type="button" onClick={() => onFull()}>
          Full view
        </button>
      </header>
      <PresetBar compact />
      {playlist ? (
        <ol className="compact-songs" aria-label={`Playlist: ${playlist.name}`}>
          {rows.map(({ track, tones }, i) => {
            const tone = tones[guitar.id];
            const on = !!tone && tone.id === recipe?.id;
            return (
              <li key={track.key} ref={on ? current : undefined} className={on ? 'current' : undefined}>
                <button type="button" disabled={!tone} aria-pressed={on} onClick={() => tone && void store.loadRecipe(tone)}>
                  <span className="dim">{i + 1}</span>
                  <span className="compact-song">
                    {track.title}
                    {track.artist && <span className="dim"> · {track.artist}</span>}
                  </span>
                  <span className="mono small">{tone ? tone.pedal.name : 'no tone'}</span>
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="dim small">
          Open the gig's playlist on the Gig screen to see its songs here.{' '}
          <button className="btn small" type="button" onClick={() => onFull('gig')}>
            Open Gig
          </button>
        </p>
      )}
    </div>
  );
}
