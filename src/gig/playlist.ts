// A gig's playlist (.m3u / .m3u8 from Winamp, VirtualDJ or a karaoke program): its songs, and which have a tone
// for each guitar. Pure functions so they can be tested without a browser.

import { findTone, normalize, parseTrack, type Track } from './match';
import { recipeGuitarId, type ToneRecipe } from '../tonelab/recipe';

export interface PlaylistEntry {
  /** The #EXTINF title, as Winamp shows it. */
  title?: string;
  file: string;
}

export interface Playlist {
  name: string;
  entries: PlaylistEntry[];
}

/** .m3u8 is UTF-8; an .m3u saved by Winamp or VirtualDJ is usually Windows-1252 ("Fête" as one byte). */
export function decodePlaylist(bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function parseM3u(text: string): PlaylistEntry[] {
  const entries: PlaylistEntry[] = [];
  let title: string | undefined;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) title = line.slice(line.indexOf(',') + 1).trim() || undefined;
    else if (line && !line.startsWith('#')) {
      entries.push(title ? { title, file: line } : { file: line });
      title = undefined;
    }
  }
  return entries;
}

/** One track per song: karaoke playlists often list a song twice (another version or key). */
export function playlistTracks(entries: PlaylistEntry[]): Track[] {
  const seen = new Set<string>();
  const tracks: Track[] = [];
  for (const e of entries) {
    const track = parseTrack(e);
    const k = normalize(track.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    tracks.push(track);
  }
  return tracks;
}

export interface PlaylistRow {
  track: Track;
  /** Guitar id -> the tone the gig would load for this track (undefined = none). */
  tones: Record<string, ToneRecipe | undefined>;
}

export function playlistRows(tracks: Track[], library: ToneRecipe[], guitarIds: string[], links: Record<string, string> = {}): PlaylistRow[] {
  return tracks.map((track) => ({
    track,
    tones: Object.fromEntries(
      guitarIds.map((id) => {
        const r = findTone(track, library, id, links).recipe;
        return [id, r && recipeGuitarId(r) === id ? r : undefined];
      }),
    ),
  }));
}

/** A song as the compact view and Level match list it, with its tone on one guitar. */
export interface SongRow {
  key: string;
  title: string;
  artist?: string;
  tone?: ToneRecipe;
}

/** The songs for one guitar: the playlist's when one is open, otherwise the guitar's Library bank (one row per tone, by song). */
export function songRows(playlist: Playlist | undefined, library: ToneRecipe[], guitarId: string, links: Record<string, string> = {}): SongRow[] {
  if (playlist) {
    return playlistRows(playlistTracks(playlist.entries), library, [guitarId], links).map(({ track, tones }) => ({ key: track.key, title: track.title, artist: track.artist, tone: tones[guitarId] }));
  }
  return library
    .filter((r) => recipeGuitarId(r) === guitarId)
    .map((r) => ({ key: r.id, title: [r.request.song, r.request.part].filter(Boolean).join(' · ') || r.pedal.name, artist: r.request.artist, tone: r }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The songs and guitars that still need a tone, song by song. */
export function missingTones(rows: PlaylistRow[], guitarIds: string[]): { track: Track; guitarId: string }[] {
  return rows.flatMap((row) => guitarIds.filter((id) => !row.tones[id]).map((guitarId) => ({ track: row.track, guitarId })));
}
