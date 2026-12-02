// Track from Winamp or Spotify -> tone in the Library. Pure functions so they can be tested without a browser.

import { recipeGuitarId, type ToneRecipe } from '../tonelab/recipe';

/** Lower case, no accents, no "(live)" / "[remaster]" / "feat. X", only letters, digits and single spaces. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\s(feat\.?|ft\.?|featuring)\s.*$/, ' ')
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface Track {
  artist?: string;
  title: string;
  /** Normalized "artist|title", used for manual links. */
  key: string;
  /** Other names to try when the title has no tone: the parts of the file name, as karaoke files mix "Artist - Title" and "Title - Artist". */
  alt?: string[];
}

/** The song name without a version note after " - ", as Spotify writes "Back In Black - Remastered 2003". */
export function songTitle(title: string): string {
  return title.replace(/\s+-\s+.*$/, '').trim() || title;
}

/** How alike two names are, 0..1 (letter pairs in common), so "MOUINTAIN MUSIC" still finds "Mountain Music". */
export function similarity(a: string, b: string): number {
  const pairs = (s: string) => {
    const t = normalize(s).replace(/ /g, '');
    return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
  };
  const x = pairs(a);
  const left = pairs(b);
  const total = x.length + left.length;
  if (!x.length || !left.length) return 0;
  let common = 0;
  for (const p of x) {
    const i = left.indexOf(p);
    if (i >= 0) {
      common++;
      left.splice(i, 1);
    }
  }
  return (2 * common) / total;
}

/** Karaoke disc codes ("SC8632-06", "CB60419-13") and source tags ("sc", "td", "Mk", "lld", "8315") in file names; "CCR" is a band. */
const FILE_TAG = /^([a-zA-Z][a-z]{0,2}|\d+|[a-zA-Z]{1,5}\d[\d-]*)$/;

/** The file name in parts: "SC8632-06 - Mellencamp, John Cougar - Hurts So Good.mp3" -> ["Mellencamp, John Cougar", "Hurts So Good"]. */
function fileParts(file: string): string[] {
  let name = file.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
  try {
    name = decodeURIComponent(name);
  } catch {
    // A lone "%" in the name: keep it as is.
  }
  return name
    .replace(/^\d+\s*[-._)]\s*/, '')
    .split(/\s{2,}/)[0]
    .split(/\s+-\s+/)
    .map((p) => p.trim().replace(/^\((.*)\)$/, '$1'))
    .filter((p) => p && !FILE_TAG.test(p));
}

/**
 * Winamp's playlist title is "Artist - Title" by default; without tags it is the file name. Spotify gives the artist apart.
 * Karaoke playlists put columns in the title ("ALL YOU EVER DO IS BRING ME DOWN    LA   MAXIME": title, key, singer). Then
 * the title is the first column, and the artist is what the file name has besides the title.
 */
export function parseTrack(input: { title?: string; artist?: string; file?: string }): Track {
  const givenArtist = input.artist?.trim();
  if (givenArtist && input.title?.trim()) {
    const title = input.title.trim();
    return { artist: givenArtist, title, key: `${normalize(givenArtist)}|${normalize(title)}` };
  }
  const parts = fileParts(input.file ?? '');
  const listed = input.title?.trim() ?? '';
  const columns = listed.split(/\s{2,}|\t/);
  if ((columns.length > 1 || parts.length) && listed && !columns[0].includes(' - ')) {
    const title = columns[0].trim();
    const others = parts.filter((p) => similarity(p, title) < 0.5);
    const artist = others.length && others.length < parts.length ? others.join(' - ') : undefined;
    const alt = [...parts, parts.join(' ')].filter((p, i, all) => normalize(p) !== normalize(title) && all.indexOf(p) === i);
    return { artist, title, key: `${normalize(artist ?? '')}|${normalize(title)}`, ...(alt.length ? { alt } : {}) };
  }
  const source = listed || parts.join(' - ');
  const i = source.indexOf(' - ');
  const artist = i > 0 ? source.slice(0, i).trim() : undefined;
  const title = (i > 0 ? source.slice(i + 3) : source).trim();
  return { artist, title, key: `${normalize(artist ?? '')}|${normalize(title)}` };
}

/** The song's name to ask the AI for: the file name's spelling of the same title ("Mountain music" for "MOUINTAIN MUSIC"). */
export function songName(track: Track): string {
  const words = normalize(track.title).split(' ').length;
  return track.alt?.find((p) => normalize(p).split(' ').length === words && similarity(p, track.title) >= 0.7) ?? track.title;
}

const LINK_WORDS = new Set(['and', 'et', 'the', 'la', 'le', 'les']);

/** Same artist, also when written "Rabbitt Eddie", "Mellencamp, John Cougar" or "Massé Chantal & Réjean". */
const artistMatches = (r: ToneRecipe, artist: string) => {
  const a = normalize(r.request.artist ?? '');
  if (!a || !artist) return false;
  if (a === artist || a.includes(artist) || artist.includes(a)) return true;
  const words = (s: string) => s.split(' ').filter((w) => !LINK_WORDS.has(w));
  const [short, long] = [words(a), words(artist)].sort((x, y) => x.length - y.length);
  // "CCR" for Creedence Clearwater Revival.
  if (short.length === 1 && long.length > 1 && short[0] === long.map((w) => w[0]).join('')) return true;
  return short.length > 0 && short.every((w) => long.includes(w));
};

function candidates(track: Track, list: ToneRecipe[]): ToneRecipe[] {
  const byTitle = (title: string, artist?: string) => {
    const t = normalize(title);
    if (!t) return [];
    const hits = list.filter((r) => normalize(r.request.song ?? '') === t);
    if (!artist) return hits;
    const withArtist = hits.filter((r) => artistMatches(r, normalize(artist)));
    // "ELO" vs "Electric Light Orchestra": a title match alone still counts.
    return withArtist.length ? withArtist : hits;
  };
  const hits = byTitle(track.title, track.artist);
  if (hits.length) return hits;
  // "Back In Black - Remastered 2003", or "Artist - Title - Live" from Winamp.
  const short = songTitle(track.title);
  const shortHits = short !== track.title ? byTitle(short, track.artist) : [];
  if (shortHits.length) return shortHits;
  // A karaoke playlist title with a typo or a shorter name: the file name may have it right.
  for (const alt of track.alt ?? []) {
    const altHits = byTitle(alt, track.artist);
    if (altHits.length) return altHits;
  }
  // Some files are tagged "Title - Artist".
  return track.artist && !track.alt ? byTitle(track.artist, track.title) : [];
}

/** How close a track title is to a tone's: spelled almost the same, or the start of a longer title ("QUAND LE SOLEIL DIT BONJOUR"). */
function titleScore(title: string, song: string): number {
  const t = normalize(title);
  const s = normalize(song);
  const start = t.split(' ').length >= 3 && s.startsWith(`${t} `) ? 0.8 : 0;
  return Math.max(start, similarity(title, song));
}

/** Last resort: a tone whose title is spelled almost the same ("JOHNNY BE GOOD" for "Johnny B. Goode"). */
function closeTitle(track: Track, list: ToneRecipe[]): ToneRecipe | undefined {
  const scored = list.map((r) => ({ r, score: Math.max(...[track.title, ...(track.alt ?? [])].map((t) => titleScore(t, r.request.song ?? ''))) }));
  const best = scored.filter((s) => s.score >= 0.75).sort((a, b) => b.score - a.score)[0];
  return best && firstTone(list.filter((r) => normalize(r.request.song ?? '') === normalize(best.r.request.song ?? '')));
}

/** The song's first tone: the part saved first (the rhythm), preferring the newest "your version" of it. */
export function firstTone(list: ToneRecipe[]): ToneRecipe | undefined {
  if (!list.length) return undefined;
  const oldest = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const part = normalize(oldest.request.part ?? '');
  const edited = list
    .filter((r) => r.source === 'edited' && normalize(r.request.part ?? '') === part)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return edited[0] ?? oldest;
}

/** How much of the tone's song title is in the track title (words of 3 letters or more), 0..1. */
function titleSimilarity(trackTitle: string, toneTitle: string): number {
  const words = (s: string) => new Set(normalize(songTitle(s)).split(' ').filter((w) => w.length > 2));
  const track = words(trackTitle);
  const tone = words(toneTitle);
  if (!track.size || !tone.size) return 0;
  return [...tone].filter((w) => track.has(w)).length / tone.size;
}

/** Tones to offer when a track has none: the same artist first, then similar titles. One per song, this guitar only. */
export function suggestTones(track: Track, library: ToneRecipe[], guitarId: string, max = 3): ToneRecipe[] {
  const artist = normalize(track.artist ?? '');
  const bySong = new Map<string, ToneRecipe[]>();
  for (const r of library.filter((r) => recipeGuitarId(r) === guitarId)) {
    const k = `${normalize(r.request.artist ?? '')}|${normalize(r.request.song ?? '')}`;
    bySong.set(k, [...(bySong.get(k) ?? []), r]);
  }
  return [...bySong.values()]
    .map((tones) => {
      const r = firstTone(tones)!;
      const score = (artist && artistMatches(r, artist) ? 1 : 0) + titleSimilarity(track.title, r.request.song ?? '');
      return { r, score };
    })
    .filter((s) => s.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => s.r);
}

export interface ToneMatch {
  recipe?: ToneRecipe;
  /** Set when the recipe was matched by song title only and the player hasn't approved it, e.g. "the tone is for ELO". */
  doubt?: string;
  /** No tone for this guitar, but one exists for another guitar. */
  otherGuitar?: ToneRecipe;
}

/** Why a title match may be the wrong song: undefined when the artist matches as well. */
function matchDoubt(track: Track, r: ToneRecipe): string | undefined {
  if (!track.artist) return 'the track has no artist name';
  // Files tagged "Title - Artist" have the artist where the title should be.
  if (artistMatches(r, normalize(track.artist)) || artistMatches(r, normalize(track.title))) return undefined;
  return r.request.artist ? `the tone is for ${r.request.artist}` : 'the tone has no artist name';
}

/** Where a manual link is kept: each guitar has its own tone for a track. */
export const linkKey = (guitarId: string, trackKey: string) => `${guitarId}#${trackKey}`;

/** The tone linked to this track for this guitar; links saved before they were per guitar still count when the tone is for this guitar. */
export function linkedTone(track: Track, library: ToneRecipe[], guitarId: string, links: Record<string, string> = {}): ToneRecipe | undefined {
  const id = links[linkKey(guitarId, track.key)] ?? links[track.key];
  return id ? library.find((r) => r.id === id && recipeGuitarId(r) === guitarId) : undefined;
}

export function findTone(track: Track, library: ToneRecipe[], guitarId: string, links: Record<string, string> = {}): ToneMatch {
  const linked = linkedTone(track, library, guitarId, links);
  if (linked) return { recipe: linked };
  const mine = library.filter((r) => recipeGuitarId(r) === guitarId);
  const recipe = firstTone(candidates(track, mine));
  if (recipe) return { recipe, doubt: matchDoubt(track, recipe) };
  const close = closeTitle(track, mine);
  if (close) return { recipe: close, doubt: `the tone is for “${close.request.song}”` };
  const others = library.filter((r) => recipeGuitarId(r) !== guitarId);
  return { otherGuitar: firstTone(candidates(track, others)) ?? closeTitle(track, others) };
}
