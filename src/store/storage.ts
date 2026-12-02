// Local storage for the app: the preset library in IndexedDB, settings in localStorage.
// Everything stays on this device. Export/import moves the library between devices.

import { recipeGuitarId, type ToneRecipe } from '../tonelab/recipe';
import { DEFAULT_GUITAR, DEFAULT_GUITARS, DEFAULT_RIG, FIRST_GUITAR_ID, type GuitarProfile, type RigProfile } from '../ai/guitar';
import { DEFAULT_MODELS, type AiSettings } from '../ai/providers';
import type { Playlist } from '../gig/playlist';
import type { PresetEdits } from '../tonelab/presets';

const DB_NAME = 'tonelab-se';
const DB_VERSION = 1;
const RECIPES = 'recipes';
const BACKUPS = 'backups';

/** One connection for the whole session: opening one per call left hundreds open while adding the starter tones. */
let db: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECIPES)) db.createObjectStore(RECIPES, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BACKUPS)) db.createObjectStore(BACKUPS, { keyPath: 'createdAt' });
    };
    req.onsuccess = () => {
      // Another tab upgrading the database: let it, and reopen on the next call.
      req.result.onversionchange = () => {
        req.result.close();
        db = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    db = null;
    throw e;
  });
  return db;
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const library = {
  all: () => tx<ToneRecipe[]>(RECIPES, 'readonly', (s) => s.getAll() as IDBRequest<ToneRecipe[]>).then((r) => r.sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
  put: (r: ToneRecipe) => tx(RECIPES, 'readwrite', (s) => s.put(r)),
  /** Save many tones in one transaction: all of them or none. */
  async putMany(recipes: ToneRecipe[]): Promise<void> {
    const t = (await openDb()).transaction(RECIPES, 'readwrite');
    const s = t.objectStore(RECIPES);
    for (const r of recipes) s.put(r);
    await new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('Saving the tones was cancelled.'));
    });
  },
  remove: (id: string) => tx(RECIPES, 'readwrite', (s) => s.delete(id)),
  /** Delete every saved tone, all guitars. */
  clear: () => tx(RECIPES, 'readwrite', (s) => s.clear()),
  /** Add the tones bundled with the app (tones/all-tones.json); same ids replace older copies. */
  async addStarterTones(): Promise<number> {
    const { default: text } = await import('../../tones/all-tones.json?raw');
    return library.importJson(text);
  },
  /** A saved tone for this song, made for this guitar. */
  async find(song: string | undefined, artist: string | undefined, part: string | undefined, guitarId: string): Promise<ToneRecipe | undefined> {
    const n = (x?: string) => (x ?? '').trim().toLowerCase();
    const all = await library.all();
    return all.find(
      (r) =>
        recipeGuitarId(r) === guitarId &&
        n(r.request.song) === n(song) &&
        n(r.request.artist) === n(artist) &&
        (n(part) === '' || n(r.request.part) === n(part)) &&
        (n(song) || n(artist)),
    );
  },
  async exportJson(): Promise<string> {
    return JSON.stringify({ kind: 'tonelab-se-library', version: 1, recipes: await library.all() }, null, 1);
  },
  async importJson(text: string): Promise<number> {
    const data = JSON.parse(text);
    if (data?.kind !== 'tonelab-se-library' || !Array.isArray(data.recipes)) throw new Error('Not a Tonelab library file.');
    await library.putMany(data.recipes);
    return data.recipes.length;
  },
};

export const backups = {
  all: () => tx<{ createdAt: string; channel: number; sysexHex: string }[]>(BACKUPS, 'readonly', (s) => s.getAll() as IDBRequest<any[]>),
  put: (b: { createdAt: string; channel: number; sysexHex: string; kind: string }) => tx(BACKUPS, 'readwrite', (s) => s.put(b)),
};

// ----- settings -----

export interface AppSettings {
  ai: AiSettings;
  guitars: GuitarProfile[];
  /** The guitar being played now. */
  activeGuitarId: string;
  /** The Library shows every guitar's tones instead of the active guitar's bank. */
  libraryShowAll?: boolean;
  /** Load each Winamp or Spotify track's tone as it starts (Gig screen). */
  gigFollow?: boolean;
  /** linkKey(guitar id, track key) -> recipe id, for tracks the automatic match gets wrong. Older links are by track key alone. */
  trackLinks?: Record<string, string>;
  /** The gig's playlist (.m3u), to see which songs have a tone for each guitar. */
  playlist?: Playlist;
  /** Guitar id -> preset id loaded when a gig track has no tone; "" keeps the current sound. Unset = the clean preset. */
  noMatchTone?: Record<string, string>;
  /** The player's versions of the quick presets ("Save my version" on a preset), see presets.ts. */
  presetEdits?: PresetEdits;
  rig: RigProfile;
  midiChannel: number;
  lastPortName?: string;
  /** Level match: dB per point of channel volume learned from earlier soundchecks (the pedal's taper). */
  levelSlope?: number;
  /** Level match measures each tone by itself after a short wait (off: one Strum tap per measurement). */
  levelAuto?: boolean;
  /** Compact view (presets and playlist only): from the window size, or chosen with the Compact / Full view button. */
  layout?: 'auto' | 'compact' | 'full';
  /** Language for talking instead of typing (MicButton). */
  voiceLang?: 'fr-CA' | 'en-CA';
}

const SETTINGS_KEY = 'tonelab-se-settings';

export function defaultSettings(): AppSettings {
  return {
    ai: { provider: 'anthropic', apiKey: '', ...DEFAULT_MODELS.anthropic, webSearch: 'auto' },
    guitars: DEFAULT_GUITARS.map((g) => ({ ...g })),
    activeGuitarId: FIRST_GUITAR_ID,
    rig: DEFAULT_RIG,
    midiChannel: 0,
  };
}

export function loadSettings(): AppSettings {
  try {
    return parseSettings(localStorage.getItem(SETTINGS_KEY));
  } catch {
    return defaultSettings();
  }
}

/** Stored JSON -> settings. Settings from before multiple guitars ({ guitar }) keep the edited guitar as the first one. */
export function parseSettings(raw: string | null): AppSettings {
  const d = defaultSettings();
  if (!raw) return d;
  const { guitar: legacy, ...s } = JSON.parse(raw);
  let guitars: GuitarProfile[] = Array.isArray(s.guitars) && s.guitars.length ? s.guitars : d.guitars;
  if (!Array.isArray(s.guitars) && legacy) {
    guitars = [{ ...DEFAULT_GUITAR, ...legacy, id: FIRST_GUITAR_ID, kind: 'split' }, ...d.guitars.filter((g) => g.id !== FIRST_GUITAR_ID)];
  }
  const activeGuitarId = guitars.some((g) => g.id === s.activeGuitarId) ? s.activeGuitarId : guitars[0].id;
  return { ...d, ...s, ai: { ...d.ai, ...upgradeAi(s.ai) }, guitars, activeGuitarId, rig: { ...d.rig, ...s.rig } };
}

/** The models that were the defaults while web search was an on/off switch. */
const OLD_DEFAULT_MODELS = ['claude-sonnet-5-5', 'anthropic/claude-sonnet-5.5'];

/** Settings saved while web search was on/off: search becomes "auto", and the old default model moves to the new default. */
function upgradeAi(ai: any): Partial<AiSettings> | undefined {
  if (typeof ai?.webSearch !== 'boolean') return ai;
  const { webSearch: _, ...rest } = ai;
  const provider: keyof typeof DEFAULT_MODELS = rest.provider === 'openrouter' ? 'openrouter' : 'anthropic';
  return OLD_DEFAULT_MODELS.includes(rest.model) ? { ...rest, model: DEFAULT_MODELS[provider].model } : rest;
}

export function saveSettings(s: AppSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Private mode or storage blocked: settings last for this session only.
  }
}

export function downloadText(filename: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
