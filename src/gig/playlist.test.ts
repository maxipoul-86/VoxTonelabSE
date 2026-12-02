import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePlaylist, missingTones, parseM3u, playlistRows, playlistTracks, songRows } from './playlist';
import { findTone, parseTrack, songName } from './match';
import type { ToneRecipe } from '../tonelab/recipe';

const library: ToneRecipe[] = JSON.parse(readFileSync('tones/all-tones.json', 'utf8')).recipes;
const TELE = 'tele';
const GODIN = 'godin-acousticaster';

// Lines from a real gig playlist: title, key and singer in columns; file names in every order.
const M3U = [
  '#EXTM3U',
  '#EXTINF:281,ALL YOU EVER DO IS BRING ME DOWN             LA',
  'Mavericks - All You Ever Do Is Bring Me Down    sc.mp3',
  '#EXTINF:246,ALL YOU EVER DO IS BRING ME DOWN            LA   MAXIME',
  'The Mavericks - All You Ever Do Is Bring Me Down - 8315.mp3',
  '#EXTINF:55,BONNE FETE                                  SOL',
  'Bonne Fête - Mon Cher Ami    mc.mp3',
  '#EXTINF:230,HURTS SO GOOD                          LA',
  'SC8632-06 - Mellencamp, John Cougar - Hurts So Good.mp3',
  '#EXTINF:228,DRIVIN MY LIFE AWAY           MI',
  'Rabbitt Eddie - Drivin\' My Life Away     sc.mp3',
  '#EXTINF:200,MOUINTAIN MUSIC                   LA                                  MAXIME',
  'Mountain music - Alabama.mp3',
  '#EXTINF:200,NO SUCH SONG                LA',
  'Nobody - No Such Song - td.mp3',
  '',
  'reelstanne.mp3',
].join('\r\n');

describe('reading a playlist', () => {
  it('decodes UTF-8 and the Windows-1252 that Winamp and VirtualDJ write', () => {
    expect(decodePlaylist(new TextEncoder().encode('Fête'))).toBe('Fête');
    expect(decodePlaylist(new Uint8Array([0x46, 0xea, 0x74, 0x65]))).toBe('Fête');
  });

  it('pairs each file with its #EXTINF title', () => {
    const entries = parseM3u(M3U);
    expect(entries).toHaveLength(8);
    expect(entries[0]).toEqual({ title: 'ALL YOU EVER DO IS BRING ME DOWN             LA', file: 'Mavericks - All You Ever Do Is Bring Me Down    sc.mp3' });
    expect(entries[7]).toEqual({ file: 'reelstanne.mp3' });
  });

  it('lists each song once', () => {
    expect(playlistTracks(parseM3u(M3U)).map((t) => t.title)).toEqual(['ALL YOU EVER DO IS BRING ME DOWN', 'BONNE FETE', 'HURTS SO GOOD', 'DRIVIN MY LIFE AWAY', 'MOUINTAIN MUSIC', 'NO SUCH SONG', 'reelstanne']);
  });
});

describe('karaoke playlist titles', () => {
  const entries = parseM3u(M3U);

  it('keeps the title column and takes the artist from the file name', () => {
    expect(parseTrack(entries[1])).toMatchObject({ title: 'ALL YOU EVER DO IS BRING ME DOWN', artist: 'The Mavericks' });
    expect(parseTrack(entries[3])).toMatchObject({ title: 'HURTS SO GOOD', artist: 'Mellencamp, John Cougar' });
    expect(parseTrack(entries[5])).toMatchObject({ title: 'MOUINTAIN MUSIC', artist: 'Alabama', alt: ['Mountain music', 'Alabama', 'Mountain music Alabama'] });
  });

  it('keeps a band written in capitals, and the artist in parentheses', () => {
    expect(parseTrack({ title: 'BAD MOON RISING    RE', file: 'CCR - Bad moon rising   sc.mp3' }).artist).toBe('CCR');
    expect(parseTrack({ title: 'QUE LA LUNE EST BELLE CE SOIR   LA', file: 'Sc1008-04 - (Julie Daraiche) - Que La Lune Est Belle Ce Soir.mp3' }).artist).toBe('Julie Daraiche');
  });

  it('uses the file name when the title has no columns', () => {
    expect(parseTrack({ title: "YOU'RE ONLY THE LONELY SHORT", file: 'You%27re Only Lonely - Short.mp3' }).alt).toContain("You're Only Lonely");
  });

  it('finds the tone, with the artist written last name first', () => {
    const m = findTone(parseTrack(entries[4]), library, TELE);
    expect(m.recipe?.pedal.name).toBe('DRIVE');
    expect(m.doubt).toBeUndefined();
  });

  it('asks the AI for the file name spelling of a misspelled title', () => {
    expect(songName(parseTrack(entries[5]))).toBe('Mountain music');
    expect(songName(parseTrack(entries[0]))).toBe('ALL YOU EVER DO IS BRING ME DOWN');
  });
});

describe('playlist rows', () => {
  const tracks = playlistTracks(parseM3u(M3U));
  const rows = playlistRows(tracks, library, [TELE, GODIN]);

  it('shows the tone each guitar would get', () => {
    expect(rows[0].tones[TELE]?.pedal.name).toBe('BRING');
    expect(rows[2].tones[GODIN]?.pedal.name).toBe('HURTS G');
    expect(rows[5].tones[TELE]).toBeUndefined();
  });

  it('lists what is missing, song by song', () => {
    const missing = missingTones(rows, [TELE, GODIN]);
    expect(missing.filter((m) => m.track.title === 'NO SUCH SONG').map((m) => m.guitarId)).toEqual([TELE, GODIN]);
    expect(missing.some((m) => m.track.title === 'ALL YOU EVER DO IS BRING ME DOWN' && m.guitarId === TELE)).toBe(false);
  });

  it("does not count another guitar's linked tone", () => {
    const tele = rows[0].tones[TELE]!;
    const linked = playlistRows([tracks[5]], library, [TELE, GODIN], { [tracks[5].key]: tele.id });
    expect(linked[0].tones[TELE]?.id).toBe(tele.id);
    expect(linked[0].tones[GODIN]).toBeUndefined();
  });
});

describe('songs for the compact view and Level match', () => {
  it("lists the playlist's songs with this guitar's tone", () => {
    const rows = songRows({ name: 'Gig', entries: parseM3u(M3U) }, library, TELE);
    expect(rows[0]).toMatchObject({ title: 'ALL YOU EVER DO IS BRING ME DOWN' });
    expect(rows[0].tone?.pedal.name).toBe('BRING');
    expect(rows[5].tone).toBeUndefined();
  });

  it("without a playlist, lists the guitar's Library bank by song", () => {
    const rows = songRows(undefined, library, GODIN);
    expect(rows.length).toBe(library.filter((r) => r.guitarId === GODIN).length);
    expect(rows.every((r) => r.tone?.guitarId === GODIN)).toBe(true);
    expect(rows.map((r) => r.title)).toEqual([...rows.map((r) => r.title)].sort((a, b) => a.localeCompare(b)));
  });
});
