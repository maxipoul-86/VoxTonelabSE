// Level match: a soundcheck that brings the quick presets and every song's tone (the playlist's, or the Library bank
// without one) to the loudness of the CLEAN preset, heard through the PA by the tablet's microphone.

import { useEffect, useMemo, useRef, useState } from 'react';
import { store, useStore } from './store';
import { CloseButton, Modal } from './Modal';
import { GuitarSetupLine } from './GuitarSwitch';
import { Meter } from '../audio/meter';
import { DEFAULT_SLOPE, GAIN_SLOPE, MATCH_DB,measuredSlope, nextVolume, noiseDb, shiftVolume, strumLoudness, strumProblem, type Try } from '../audio/loudness';
import { activeGuitar } from '../ai/guitar';
import { isPreset, presetsFor } from '../tonelab/presets';
import { songRows } from '../gig/playlist';
import { levelKey, type ToneRecipe } from '../tonelab/recipe';

const SILENCE_MS = 2000;
const STRUM_MS = 4000;
const LEAD_IN_MS = 1200;
const MAX_TRIES = 5;

type Phase = 'intro' | 'silence' | 'reference' | 'tone' | 'done';
type Status = 'matched' | 'kept' | 'skipped';
interface Result {
  recipe: ToneRecipe;
  /** The tone as it ended (the same as recipe when skipped). */
  final: ToneRecipe;
  status: Status;
}

const a = (r: ToneRecipe) => r.pedal.channelA;
const change = (from: number, to: number) => (from === to ? from.toFixed(1) : `${from.toFixed(1)} → ${to.toFixed(1)}`);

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
  // Tones already matched to this CLEAN are left for "All again": a soundcheck of 100+ tones takes several sittings.
  const cleanKey = levelKey(clean);
  const todo = everything.filter((r) => r.levelMatch?.clean !== cleanKey);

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
  /** The knob being set: the volume, then the gain when the player raises it with the volume at 10. */
  const [knob, setKnob] = useState<'volume' | 'gain'>('volume');
  /** The last strum's loudness, to start the gain from. */
  const [lastDb, setLastDb] = useState(0);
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
    setKnob('volume');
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
    const changed = a(r).volume !== a(original).volume || a(r).gain !== a(original).gain;
    // Saved right away, so stopping halfway keeps what's done. A preset that needed no change isn't saved:
    // it would become "your version" for nothing, and checking it again next time takes one strum.
    if (status !== 'skipped' && (changed || !isPreset(r.id))) await store.saveLevels({ ...r, levelMatch: { at: new Date().toISOString(), clean: cleanKey } });
    // The pedal's volume taper, learned from the first and last strums of this tone.
    const slope = knob === 'volume' && last.length > 1 ? measuredSlope(last[0], last[last.length - 1]) : undefined;
    if (slope) store.updateSettings({ levelSlope: Math.round(((settings.levelSlope ?? slope) + slope) * 50) / 100 });
    setResults((rs) => [...rs, { recipe: original, final: status === 'skipped' ? original : r, status }]);
    goTo(index + 1);
  };

  /** Sets channel A's knob (B's volume follows by the same points; B's gain stays, the lead has its own drive), and sends it. */
  const apply = (to: number, which = knob) => {
    const ch = a(working!);
    const b = working!.pedal.channelB;
    const updated: ToneRecipe =
      which === 'volume'
        ? { ...working!, pedal: { ...working!.pedal, channelA: { ...ch, volume: to }, channelB: b && { ...b, volume: shiftVolume(b.volume, to - ch.volume) } } }
        : { ...working!, pedal: { ...working!.pedal, channelA: { ...ch, gain: to } } };
    setWorking(updated);
    void store.loadRecipe(updated);
  };

  const measureTone = async () => {
    const db = await strum();
    if (db === undefined || !working) return;
    setLastDb(db);
    const now = a(working)[knob];
    const all = [...tries, { volume: now, db }];
    setTries(all);
    const diff = db - reference;
    if (Math.abs(diff) <= MATCH_DB) return finish('matched', all);
    const next = nextVolume(all, reference, knob === 'gain' ? GAIN_SLOPE : (settings.levelSlope ?? DEFAULT_SLOPE));
    if (next === now) {
      setStuck(true);
      setMessage(
        knob === 'volume' && diff < 0
          ? `${vs(diff)} with the volume at ${now.toFixed(1)}. Raise the gain to get there (a bit more drive), keep it as is, or skip it.`
          : `${vs(diff)} with the ${knob} at ${now.toFixed(1)}: it can't go further. Keep it as is, or skip it and fix the tone (another amp).`,
      );
      return;
    }
    if (all.length >= MAX_TRIES) {
      setStuck(true);
      setMessage(`Still ${vs(diff)} after ${all.length} strums. Keep this ${knob}, or skip it.`);
      return;
    }
    apply(next);
    setMessage(`${vs(diff)}: ${knob} ${now.toFixed(1)} → ${next.toFixed(1)}. Strum again to check.`);
  };

  /** Second step with the volume at 10: the gain, starting from the last strum. */
  const raiseGain = () => {
    const gain = a(working!).gain;
    const next = nextVolume([{ volume: gain, db: lastDb }], reference, GAIN_SLOPE);
    setKnob('gain');
    setTries([]);
    setStuck(false);
    apply(next, 'gain');
    setMessage(`Gain ${gain.toFixed(1)} → ${next.toFixed(1)}: a bit more drive. Strum again to check.`);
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
            {settings.playlist ? `the songs of the playlist "${settings.playlist.name}"` : 'your Library tones for this guitar'}. Each tone is saved as soon as it's
            matched: stop at any time, and the next Level match picks up where you left off.
          </p>
          <p className="small">
            {todo.length ? `${everything.length - todo.length} of ${everything.length} already matched to this CLEAN, ${todo.length} left.` : `All ${everything.length} tones are matched to this CLEAN.`}{' '}
            Changing CLEAN starts them all over.
          </p>
          <ul className="small">
            <li>Set CLEAN by ear first: it is the level every tone will match.</li>
            <li>PA at its gig level, the tablet in one spot facing the speaker for the whole soundcheck.</li>
            <li>Set the guitar as each tone shows (pickup, single coil or humbucker, volume and tone) before you strum. Volume pedal fully down (toe).</li>
            <li>Each time, strum the same chord the same way for 4 seconds when it says "Listening".</li>
          </ul>
          {!connected && <p className="notice error">Connect the pedal first (MIDI).</p>}
          <div className="row-gap wrap">
            {!!todo.length && (
              <button className="btn primary" type="button" disabled={!connected} onClick={() => start(todo)}>
                {todo.length < everything.length ? `Continue (${todo.length} left)` : `Start (${todo.length} tones)`}
              </button>
            )}
            {todo.length < everything.length && (
              <button className="btn" type="button" disabled={!connected} onClick={() => start(everything)}>
                All again ({everything.length})
              </button>
            )}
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
            <strong>CLEAN</strong> is loaded. Set the guitar as shown, then strum your chord: this is the level every tone will match.
          </p>
          <GuitarSetupLine recipe={clean} />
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
            <strong>{label(working)}</strong>{' '}
            <span className="mono small">
              volume {a(working).volume.toFixed(1)}
              {knob === 'gain' && ` · gain ${a(working).gain.toFixed(1)}`}
            </span>
          </p>
          <GuitarSetupLine recipe={working} />
          <div className="row-gap wrap">
            {!stuck && (
              <button className="btn primary" type="button" disabled={!!busy} onClick={() => void measureTone()}>
                Strum
              </button>
            )}
            {stuck && knob === 'volume' && a(working).volume === 10 && lastDb < reference && (
              <button className="btn primary" type="button" onClick={raiseGain}>
                Raise gain
              </button>
            )}
            {stuck && (
              <button className="btn" type="button" onClick={() => void finish('kept')}>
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
                <td className="mono">
                  volume {change(a(r.recipe).volume, a(r.final).volume)}
                  {a(r.recipe).gain !== a(r.final).gain && ` · gain ${change(a(r.recipe).gain, a(r.final).gain)}`}
                </td>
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
