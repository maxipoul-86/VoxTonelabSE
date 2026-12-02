// The gig's playlist on the Gig screen: every song, the tone it gets on each guitar, and a button to make the missing ones.

import { useMemo, useRef, useState } from 'react';
import { store, useStore } from './store';
import { LevelMatch } from './LevelMatch';
import { library } from '../store/storage';
import { missingTones, playlistRows, playlistTracks } from '../gig/playlist';
import type { ToneRecipe } from '../tonelab/recipe';

export function Playlist() {
  const playlist = useStore((s) => s.settings.playlist);
  const guitars = useStore((s) => s.settings.guitars);
  const links = useStore((s) => s.settings.trackLinks);
  const items = useStore((s) => s.library);
  const job = useStore((s) => s.playlistJob);
  const playing = useStore((s) => s.gig.track?.key);
  const file = useRef<HTMLInputElement>(null);
  const [leveling, setLeveling] = useState(false);
  const ids = guitars.map((g) => g.id);
  const rows = useMemo(
    () => (playlist ? playlistRows(playlistTracks(playlist.entries), items, ids, links) : []),
    [playlist, items, links, ids.join()],
  );
  const missing = missingTones(rows, ids);

  const load = (r: ToneRecipe, guitarId: string) => {
    store.setActiveGuitar(guitarId);
    void store.loadRecipe(r);
  };

  const make = () => {
    const minutes = Math.max(1, Math.round(missing.length * 0.75));
    if (!confirm(`Make ${missing.length} tones with the AI? Each one is a call on your API key, about ${minutes} min in all. Each tone is saved to the Library as it is made; you can stop at any time.`)) return;
    void store.makeMissingTones();
  };

  const addStarter = async () => {
    try {
      const count = await library.addStarterTones();
      await store.refreshLibrary();
      store.toast(`Added ${count} starter tones`, 'ok');
    } catch (err) {
      store.toast((err as Error).message, 'error');
    }
  };

  return (
    <section className="card playlist">
      <div className="row-between wrap">
        <h2>{playlist ? `Playlist: ${playlist.name}` : 'Playlist'}</h2>
        <div className="row-gap">
          {playlist && (
            <button className="btn small" type="button" disabled={job?.running} onClick={() => setLeveling(true)}>
              Level match…
            </button>
          )}
          <button className="btn small" type="button" onClick={() => file.current?.click()}>
            {playlist ? 'Open another…' : 'Open playlist (.m3u)'}
          </button>
          {playlist && (
            <button className="btn small" type="button" disabled={job?.running} onClick={() => store.closePlaylist()}>
              Close
            </button>
          )}
        </div>
        <input
          ref={file}
          type="file"
          accept=".m3u,.m3u8,audio/x-mpegurl,audio/mpegurl"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) store.openPlaylist(f.name, await f.arrayBuffer());
            e.target.value = '';
          }}
        />
      </div>
      {!playlist && <p className="dim">Open the gig's Winamp playlist to see which songs have a tone for each guitar, and make the missing ones.</p>}
      {playlist && (
        <>
          <p className="dim small">
            {rows.length} songs ·{' '}
            {guitars.map((g) => `${rows.filter((r) => r.tones[g.id]).length} with a tone on the ${g.name}`).join(' · ')}
          </p>
          {job?.running ? (
            <div className="notice row-gap wrap">
              <span>
                Making tone {job.done + job.failed.length + 1} of {job.total}: <strong>{job.current}</strong>…
              </span>
              <button className="btn small" type="button" onClick={() => store.stopMakingTones()}>
                Stop after this one
              </button>
            </div>
          ) : (
            !!missing.length && (
              <div className="row-gap wrap">
                <button className="btn primary" type="button" onClick={make}>
                  Make the {missing.length} missing tones
                </button>
                <button className="btn" type="button" onClick={() => void addStarter()}>
                  Add starter tones
                </button>
              </div>
            )
          )}
          {!!job?.failed.length && !job.running && (
            <div className="notice error">
              <strong>Not made:</strong>
              <ul>
                {job.failed.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              Run it again to retry; the tones already made are kept.
            </div>
          )}
          <div className="playlist-scroll">
            <table className="playlist-table">
              <thead>
                <tr>
                  <th>Song</th>
                  {guitars.map((g) => (
                    <th key={g.id}>{g.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ track, tones }) => (
                  <tr key={track.key} className={track.key === playing ? 'current' : undefined}>
                    <td>
                      <strong>{track.title}</strong>
                      {track.artist && <span className="dim small"> {track.artist}</span>}
                    </td>
                    {guitars.map((g) => {
                      const r = tones[g.id];
                      return (
                        <td key={g.id}>
                          {r ? (
                            <button className="btn small" type="button" title={`Load ${[r.request.song, r.request.artist].filter(Boolean).join(' – ')} for the ${g.name}`} onClick={() => load(r, g.id)}>
                              <span className="lcd small">{r.pedal.name}</span>
                            </button>
                          ) : (
                            <span className="dim">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {leveling && <LevelMatch onClose={() => setLeveling(false)} />}
    </section>
  );
}
