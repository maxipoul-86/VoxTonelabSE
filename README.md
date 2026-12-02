# Tonelab SE Tone Assistant

Turns a song or band into VOX Tonelab SE settings, shows the pedal as a live on-screen panel, and sends everything over MIDI (Roland UM-ONE mk2). Runs in Chrome or Edge on the laptop and in Chrome on Android (Galaxy Tab S9 FE, Galaxy S23 Ultra).

## Run it on the laptop

Requires Node.js 22.12 or later (the current LTS from nodejs.org is fine). Vite 8 and Vitest 5 do not run on Node 20.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (protocol, MIDI client, tone engine)
npm run build      # production build in dist/
npm run build:single  # the whole app in one file: dist-single/index.html
```

Web MIDI works on `localhost`, so the dev server is enough on the laptop. Chrome asks for MIDI permission (including SysEx) the first time you connect.

`dist-single/index.html` opens straight from disk with no server (double-click it). It keeps its own Library and settings, apart from the Pages version: move tones with the Library export and import. It does not install as an app or work offline the way the Pages version does.

## Use it on the tablet or phone

Android Chrome only allows Web MIDI on HTTPS, so the app is published with GitHub Pages at <https://maxipoul-86.github.io/VoxTonelabSE/>:

1. Once, in the repository: Settings › Pages › Source: **GitHub Actions**.
2. Every push to `main` runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which tests, builds and publishes the app.
3. Open the Pages URL in Chrome on the tablet, then "Add to Home screen" to install it.

Cable: UM-ONE mk2 → USB-C (male) to USB-A (female) OTG adapter → tablet.

## Gigs with Winamp or Spotify

The app can load each song's tone by itself as the player starts the track. The player, the app (in Chrome) and the UM-ONE must be on the same Windows laptop. It works with classic Winamp 5.x and the Spotify desktop app (Free or Premium, nothing to sign in to).

1. Get the bridge: **Download the bridge (.zip)** on the Gig screen (or use `tools/` in this repository) and unzip it anywhere. Double-click `Winamp bridge.cmd` or `Spotify bridge.cmd` and keep its window open. It only reads what the player is playing and tells the app; nothing to install. Run one bridge at a time.
2. Start the player and connect the pedal under MIDI.
3. Open **Gig** and turn on **Follow Winamp or Spotify**. It stays on next time you open the app.

When a track starts, the app finds the song in the Library bank of the guitar you're playing and loads its first tone into the pedal's edit buffer (nothing is stored), usually about 0.1 s after the track starts. For Winamp, name your files or tags `Artist - Title` so the songs match; Spotify gives the artist and title itself, and version notes like "- Remastered 2003" are ignored. Karaoke playlists whose titles are columns (`ALL YOU EVER DO IS BRING ME DOWN    LA   MAXIME`: title, key, singer) work too: the app takes the first column as the title and the artist from the file name, in either order (`Rabbitt Eddie - Drivin' My Life Away`), and still finds a title with a small typo, marked as a close match.

When a track has no tone, the app loads the guitar's **CLEAN** preset instead of keeping the last song's sound. Pick another preset, or "Keep the current sound", under **When a track has no tone** on the Gig screen.

### The gig's playlist

**Open playlist (.m3u)** on the Gig screen lists every song of a Winamp or VirtualDJ playlist with the tone it gets on each guitar (tap one to load it). **Make the N missing tones** has the AI make a tone for every song and guitar that has none, one after the other, on your API key. Each tone goes to the Library as soon as it is made: stop at any time, and run it again to pick up the rest. The starter tones already cover the songs of the two gig playlists `Tante Ghislaine` and `26 decembre 2025 Party des Paquet` on both guitars: press **Add starter tones** first.

The Spotify bridge reads the "now playing" information Windows shows in its media pop-up, so it can follow other players too: `media-bridge.ps1 -App Chrome` follows YouTube in Chrome, for example. If a track gets the wrong tone or none, pick one under **Tone for this track**: the app remembers it.

## Screens

| Screen | What it does |
| --- | --- |
| Pedal | **Quick presets** (CLEAN, COUNTRY, NEW CTRY, ROCK, FOLK, made for the guitar being played) for songs without a backing track; **Save my version** on a preset keeps your changes in that preset (marked with a blue dot, **Restore original** brings it back). Live two-way copy of the pedal: amp channels A/B, cabinets, effects, footswitches, expression pedals, guitar setup card. Knobs moved away from the loaded recipe turn blue. **Swap A ⇄ B** swaps the channels; **Fine tune…** has the fast model (Haiku) adjust the loaded tone from a typed or spoken request. |
| Find | Song / artist / part → tone from the AI (Anthropic or OpenRouter), web search only when needed (or always / never), "Adjust it" for quick follow-ups. The mic buttons let you talk instead of typing, in Québec French or English (Chrome, needs internet). |
| Library | Saved tones (AI suggestions and your own versions), one bank per guitar. Export/import as JSON to move between devices, **Add starter tones** loads the tones bundled in `tones/`, **Delete all…** empties it. |
| Gig | Follows Winamp or Spotify and loads each track's tone as it starts; the gig's playlist with each song's tone per guitar, and the missing ones made by the AI. |
| MIDI | Connect, device inquiry, round-trip test, full backup, traffic log, and a **virtual Tonelab** for testing without hardware. |
| Settings | AI provider, key and models; guitar and rig profile. |
| Level match | A soundcheck through the PA: the tablet's microphone hears each tone while you strum the same chord for 4 seconds, and the app sets its channel volume to the loudness of **CLEAN** (set CLEAN by ear first), usually in 2 strums. Keep the PA at a moderate level, the tablet about 1 m in front of the speaker and yourself a few metres from the tablet: tones are only compared to CLEAN, and a phone microphone reads loud sound wrong. The soundcheck starts by strumming with the guitar's volume at 0, so the app knows how loud the strings themselves are: CLEAN must be 20 dB above them, each tone 12 dB, and CLEAN must leave 12 dB under the microphone's limit. A tone too loud for the microphone to read is turned down by 2 points and measured again. It goes through the quick presets and the playlist's songs (or the Library tones of the guitar being played, without a playlist) and saves each tone with its new volume; channel B moves by the same amount, so a lead boost stays. Each step shows how to set the guitar (pickup, single coil or humbucker, volume and tone). When a tone is still too quiet with the volume at 10, **Raise gain** adds a bit of drive on channel A until it matches. With **Auto advance** (on by default), each measurement starts by itself after a short countdown, 3 s, or 8 s when the next tone needs another guitar setup, so you can just keep strumming; a strum that can't be used pauses it until you tap **Strum**. Each tone is saved as soon as it's matched, so a long list can take several sittings: **Continue** picks up the tones not yet matched to the current CLEAN (changing CLEAN starts them all over). **Level match…** on the Pedal screen or the playlist. |
| Compact | Only the quick presets and the gig's playlist (tap a song to load its tone), for a split screen or pop-up window next to Ultimate Guitar, or the phone. It turns on by itself in a small window; **Compact** at the bottom of the menu and **Full view** switch either way, and the app remembers the choice. |

## Safety

- Tones load into the pedal's **edit buffer** only (func `40`). The app never writes to the pedal's program slots; to keep a sound on the pedal, use its own WRITE button.
- Take a **Full backup** under MIDI before storing anything. Backups are kept in the app and downloaded as a file.
- The API key is kept in this browser's local storage on this device only.

## Code map

| Folder | Contents |
| --- | --- |
| `src/tonelab/` | The Tonelab SE protocol from the VOX MIDI Implementation v1.0: parameter map (`spec.ts`), value scales, 7-bit packing, SysEx builders/parser, program read/write, recipes, quick presets (`presets.json`). |
| `src/midi/` | Web MIDI connection, high-level client with timeouts, virtual pedal. |
| `src/ai/` | Prompt, JSON schema, Anthropic/OpenRouter adapters, tone engine, learning from your edits. |
| `src/store/` | IndexedDB library and settings. |
| `src/gig/` | Player bridge connection, track-to-tone matching, playlists (.m3u). |
| `tools/` | The Winamp and Spotify bridges (PowerShell), sharing `bridge-server.ps1`. |
| `src/ui/` | React screens. |

Before trusting it on the real pedal, run the checklist in [docs/HARDWARE-TEST.md](docs/HARDWARE-TEST.md).
