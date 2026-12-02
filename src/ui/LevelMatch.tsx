// Level match: a soundcheck that brings the quick presets and every song's tone (the playlist's, or the Library bank
// without one) to the loudness of the CLEAN preset, heard through the PA by the tablet's microphone.

import { useEffect, useMemo, useRef, useState } from 'react';
import { store, useStore } from './store';
import { CloseButton, Modal } from './Modal';
import { Meter } from '../audio/meter';
import { DEFAULT_SLOPE, MATCH_DB, measuredSlope, nextVolume, noiseDb, shiftVolume, strumLoudness, strumProblem, type Try } from '../audio/loudness';
import { activeGuitar } from '../ai/guitar';
import { presetsFor } from '../tonelab/presets';
import { songRows } from '../gig/playlist';
import type { ToneRecipe } from '../tonelab/recipe';

const SILENCE_MS = 2000;
const STRUM_MS = 4000;
const LEAD_IN_MS = 1200;
const MAX_TRIES = 5;

type Phase = 'intro' | 'silence' | 'reference' | 'tone' | 'done';
type Status = 'matched' | 'kept' | 'skipped';
interface Result {
  recipe: ToneRecipe;
  from: number;
  to: number;
  status: Status;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const vs = (diff: number) => `${Math.abs(diff).toFixed(1)} dB ${diff < 0 ? 'quieter' : 'louder'} than CLEAN`;
const label = (r: ToneRecipe) => [r.pedal.name, r.request.song].filter(Boolean).join(' · ');

export function LevelMatch({ onClose }: { onClose: () => void }) {
  const settings = useStore((s) => s.settings);
  const items = useStore((s) => s.library);
  const connected = useStore((s) => s.conn.status === 'connected');
  const loaded = useStore((s) => s.recipe);
  const guitar = activeGuitar(settings);
  const clean = presetsFor(guitar, settings.presetEdits)[0];
  // Every preset but CLEAN, then the songs' tones, each once.
  const everything = useMemo(() => {
    const songs = songRows(settings.playlist, items, guitar.id, settings.trackLinks).flatMap((r) => (r.tone ? [r.tone] : []));
    const seen = new Set<string>([clean.id]);
    return [...presetsFor(guitar, settings.presetEdits), ...songs].filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  }, [settings.playlist, settings.trackLinks, settings.presetEdits, items, guitar, clean.id]);

  const meter = useRef(new Meter());
  useEffect(() => () => meter.current.close(), []);
  const [phase, setPhase] = useState<Phase>('intro');
  // The list is fixed when the soundcheck starts, so saving a tone doesn't reshuffle it.
  const [queue, setQueue] = useState<ToneRecipe[]>([]);
  const [index, setIndex] = useState(0);
  const [working, setWorking] = useState<ToneRecipe | null>(null);
  const [tries, setTries] = useState<Try[]>([]);
  const [noise, setNoise] = useState(-120);
  const [reference, setReference] = useState(0);
  const [results, setResults] = useState<Result[]>([]);
  const [message, setMessage] = useState('');
  /** A tone that can't be matched (volume at 10, or too many strums): the player keeps it or skips it. */
  const [stuck, setStuck] = useState(false);
  const [busy, setBusy] = useState<'ready' | 'listening' | null>(null);
  const [level, setLevel] = useState<number>();

  const listen = async (ms: number, leadIn = true) => {
    try {
      if (leadIn) {
        setBusy('ready');
        await meter.current.open();
        await sleep(LEAD_IN_MS);
      }
      setBusy('listening');
      return await meter.current.record(ms, setLevel);
    } catch (e) {
      setMessage(`The microphone can't be used: ${(e as Error).message}`);
      return undefined;
    } finally {
      setBusy(null);
      setLevel(undefined);
    }
  };

  const start = (list: ToneRecipe[]) => {
    setQueue(list);
    setResults([]);
    setMessage('');
    setPhase('silence');
  };

  const measureRoom = async () => {
    const rec = await listen(SILENCE_MS, false);
    if (!rec) return;
    setNoise(noiseDb(rec.blocks));
    setMessage('');
    setPhase('reference');
    void store.loadRecipe(clean);
  };

  const goTo = (i: number, list = queue) => {
    setStuck(false);
    setTries([]);
    if (i >= list.length) {
      setPhase('done');
      setMessage('');
      return;
    }
    setIndex(i);
    setWorking(list[i]);
    setPhase('tone');
    setMessage('');
    void store.loadRecipe(list[i]);
  };

  const strum = async () => {
    const rec = await listen(STRUM_MS);
    if (!rec) return undefined;
    const s = strumLoudness(rec.blocks);
    const problem = strumProblem(s, noise, rec.clipped);
    if (problem) {
      setMessage(problem);
      return undefined;
    }
    return s!.db;
  };

  const measureReference = async () => {
    const db = await strum();
    if (db === undefined) return;
    setReference(db);
    goTo(0);
  };

  const finish = async (status: Status, last: Try[] = tries) => {
    const original = queue[index];
    const r = working!;
    const changed = r.pedal.channelA.volume !== original.pedal.channelA.volume;
    if (status !== 'skipped' && changed) await store.saveLevels(r);
    // The pedal's taper, learned from the first and last strums of this tone.
    const slope = last.length > 1 ? measuredSlope(last[0], last[last.length - 1]) : undefined;
    if (slope) store.updateSettings({ levelSlope: Math.round(((settings.levelSlope ?? slope) + slope) * 50) / 100 });
    setResults((rs) => [...rs, { recipe: original, from: original.pedal.channelA.volume, to: status === 'skipped' ? original.pedal.channelA.volume : r.pedal.channelA.volume, status }]);
    goTo(index + 1);
  };

  const measureTone = async () => {
    const db = await strum();
    if (db === undefined || !working) return;
    const a = working.pedal.channelA.volume;
    const all = [...tries, { volume: a, db }];
    setTries(all);
    const diff = db - reference;
    if (Math.abs(diff) <= MATCH_DB) return finish('matched', all);
    const next = nextVolume(all, reference, settings.levelSlope ?? DEFAULT_SLOPE);
    if (next === a) {
      setStuck(true);
      setMessage(`${vs(diff)} with the volume already at ${a.toFixed(1)}: it can't go further. Keep it as is, or skip it and fix the tone (less gain, or another amp).`);
      return;
    }
    if (all.length >= MAX_TRIES) {
      setStuck(true);
      setMessage(`Still ${vs(diff)} after ${all.length} strums. Keep this volume, or skip it.`);
      return;
    }
    const b = working.pedal.channelB;
    const updated: ToneRecipe = {
      ...working,
      pedal: { ...working.pedal, channelA: { ...working.pedal.channelA, volume: next }, channelB: b && { ...b, volume: shiftVolume(b.volume, next - a) } },
    };
    setWorking(updated);
    void store.loadRecipe(updated);
    setMessage(`${vs(diff)}: volume ${a.toFixed(1)} → ${next.toFixed(1)}. Strum again to check.`);
  };

  const meterBar = (
    <div className="level-meter" aria-hidden="true">
      <div style={{ width: `${level === undefined ? 0 : Math.min(100, Math.max(0, ((level + 60) / 60) * 100))}%` }} />
    </div>
  );
  const busyText = busy === 'ready' ? 'Get ready…' : busy === 'listening' ? (phase === 'silence' ? 'Stay quiet…' : 'Listening… keep strumming') : '';

  return (
    <Modal label="Level match" onClose={onClose}>
      <div className="row-between">
        <h2>Level match</h2>
        <CloseButton onClose={onClose} />
      </div>

      {phase === 'intro' && (
        <>
          <p>
            Brings every tone to the loudness of <strong>CLEAN</strong> on the {guitar.name}: the {everything.length} other tones are the quick presets and{' '}
            {settings.playlist ? `the songs of the playlist "${settings.playlist.name}"` : 'your Library tones for this guitar'}. Each matched tone is saved with its new volume.
          </p>
          <ul className="small">
            <li>Set CLEAN by ear first: it is the level every tone will match.</li>
            <li>PA at its gig level, the tablet in one spot facing the speaker for the whole soundcheck.</li>
            <li>Guitar volume at 10, volume pedal fully down (toe).</li>
            <li>Each time, strum the same chord the same way for 4 seconds when it says "Listening".</li>
          </ul>
          {!connected && <p className="notice error">Connect the pedal first (MIDI).</p>}
          <div className="row-gap wrap">
            <button className="btn primary" type="button" disabled={!connected || !everything.length} onClick={() => start(everything)}>
              Start ({everything.length} tones)
            </button>
            {loaded && loaded.id !== clean.id && (
              <button className="btn" type="button" disabled={!connected} onClick={() => start([loaded])}>
                Only {loaded.pedal.name}
              </button>
            )}
          </div>
        </>
      )}

      {phase === 'silence' && (
        <>
          <p>First the room's noise: stay quiet for 2 seconds, guitar muted.</p>
          <button className="btn primary" type="button" disabled={!!busy} onClick={() => void measureRoom()}>
            Measure the room
          </button>
        </>
      )}

      {phase === 'reference' && (
        <>
          <p>
            <strong>CLEAN</strong> is loaded. Strum your chord: this is the level every tone will match.
          </p>
          <button className="btn primary" type="button" disabled={!!busy} onClick={() => void measureReference()}>
            Strum CLEAN
          </button>
        </>
      )}

      {phase === 'tone' && working && (
        <>
          <p>
            <span className="dim">
              Tone {index + 1} of {queue.length}
            </span>{' '}
            <strong>{label(working)}</strong> <span className="mono small">volume {working.pedal.channelA.volume.toFixed(1)}</span>
          </p>
          <div className="row-gap wrap">
            {!stuck && (
              <button className="btn primary" type="button" disabled={!!busy} onClick={() => void measureTone()}>
                Strum
              </button>
            )}
            {stuck && (
              <button className="btn primary" type="button" onClick={() => void finish('kept')}>
                Keep it
              </button>
            )}
            <button className="btn" type="button" disabled={!!busy} onClick={() => void finish('skipped')}>
              Skip
            </button>
          </div>
        </>
      )}

      {(busy || level !== undefined) && (
        <div className="level-live">
          {meterBar}
          <span className="small">{busyText}</span>
        </div>
      )}
      {message && <p className="notice">{message}</p>}

      {!!results.length && (
        <table className="level-results small">
          <tbody>
            {results.map((r) => (
              <tr key={r.recipe.id}>
                <td>{label(r.recipe)}</td>
                <td className="mono">{r.from === r.to ? r.from.toFixed(1) : `${r.from.toFixed(1)} → ${r.to.toFixed(1)}`}</td>
                <td className={r.status === 'skipped' ? 'dim' : undefined}>{r.status === 'matched' ? 'matched' : r.status === 'kept' ? 'kept, not matched' : 'skipped'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {phase === 'done' && (
        <button className="btn primary" type="button" onClick={onClose}>
          Done
        </button>
      )}
    </Modal>
  );
}
