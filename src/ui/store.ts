// App state in one small store (no framework). Components subscribe with useStore().

import { useSyncExternalStore } from 'react';
import { getMidiAccess, listPortPairs, openWebMidi, type PortPair } from '../midi/connection';
import { TonelabClient, type GlobalSettings, type LogEntry } from '../midi/tonelabClient';
import { VirtualTonelab } from '../midi/virtualTonelab';
import { blankProgram, controlFromAddress, read, swapChannels, write, type ControlRef } from '../tonelab/program';
import { applyRecipe, defaultSetup, newId, readRecipe, recipeGuitarId, type ToneRecipe } from '../tonelab/recipe';
import { activeGuitar } from '../ai/guitar';
import { programLabel } from '../tonelab/spec';
import { backups, library, loadSettings, saveSettings, type AppSettings } from '../store/storage';
import { generateTone, learnedEdits, refineTone, type EngineResult } from '../ai/engine';
import { findTone, linkKey, parseTrack, songName, type Track } from '../gig/match';
import { decodePlaylist, missingTones, parseM3u, playlistRows, playlistTracks } from '../gig/playlist';
import { isPreset, noMatchTone, presetKey, presetsFor } from '../tonelab/presets';
import { connectBridge, type BridgeHandle, type NowPlaying } from '../gig/bridge';

export type ConnStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface AppState {
  settings: AppSettings;
  ports: PortPair[];
  conn: { status: ConnStatus; name?: string; virtual?: boolean; version?: string; error?: string };
  /** Mirror of the pedal's edit buffer (or an offline working copy). */
  program: Uint8Array;
  /** Program as the loaded recipe defined it: knobs that differ are "changed from recipe". */
  baseline: Uint8Array | null;
  recipe: ToneRecipe | null;
  slot?: number;
  global?: GlobalSettings;
  lastFromPedal?: string;
  log: LogEntry[];
  library: ToneRecipe[];
  toast?: { text: string; kind: 'info' | 'error' | 'ok'; at: number };
  gig: GigState;
  /** Making the playlist's missing tones with the AI (Gig screen). */
  playlistJob?: PlaylistJob;
}

export interface PlaylistJob {
  running: boolean;
  done: number;
  total: number;
  /** "Song · guitar" being made now. */
  current?: string;
  /** Songs that could not be made, with the reason. */
  failed: string[];
}

/** Following the player (Winamp or Spotify): bridge status, what's playing and which tone it got. */
export interface GigState {
  bridge: 'off' | 'connecting' | 'live' | 'polling' | 'unreachable';
  nowPlaying?: NowPlaying;
  track?: Track;
  toneId?: string;
  /** Why the tone may be the wrong one (matched by title only, not approved); see findTone. */
  toneDoubt?: string;
  otherGuitarToneId?: string;
  /** The preset loaded because the track has no tone (see noMatchTone). */
  fallbackId?: string;
  /** Time from the bridge seeing the track change to the pedal's ACK. */
  lastSwitchMs?: number;
}

type Listener = () => void;

class Store {
  state: AppState = {
    settings: loadSettings(),
    ports: [],
    conn: { status: 'disconnected' },
    program: blankProgram(),
    baseline: null,
    recipe: null,
    log: [],
    library: [],
    gig: { bridge: 'off' },
  };
  client: TonelabClient | null = null;
  virtual: VirtualTonelab | null = null;
  private listeners = new Set<Listener>();
  private offs: (() => void)[] = [];
  /** The cable the client talks to (not the virtual pedal), to notice when it is unplugged. */
  private port: PortPair | null = null;
  /** Disconnected with the button: no reconnecting by itself until the next Connect. */
  private stayDisconnected = false;
  private lastSend = new Map<string, number>();

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getState = () => this.state;

  set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  toast(text: string, kind: 'info' | 'error' | 'ok' = 'info') {
    this.set({ toast: { text, kind, at: Date.now() } });
  }

  // ----- settings / library -----

  updateSettings(patch: Partial<AppSettings>) {
    const guitarChanged = patch.activeGuitarId !== undefined && patch.activeGuitarId !== this.state.settings.activeGuitarId;
    const settings = { ...this.state.settings, ...patch };
    saveSettings(settings);
    this.set({ settings });
    // Swapping guitars mid-song at a gig: load the current track's tone for the new guitar.
    if (guitarChanged && this.bridge && this.state.gig.track) void this.applyTrack(this.state.gig.track);
  }

  /** The guitar being played now. */
  get guitar() {
    return activeGuitar(this.state.settings);
  }

  setActiveGuitar(id: string) {
    this.updateSettings({ activeGuitarId: id });
  }

  async refreshLibrary() {
    try {
      this.set({ library: await library.all() });
    } catch (e) {
      this.toast(`Could not open the library: ${(e as Error).message}`, 'error');
    }
  }

  // ----- gig: follow the player (Winamp or Spotify) -----

  private bridge: BridgeHandle | null = null;
  /** "index|artist|title" of the last track handled, so pausing and resuming doesn't reload it. */
  private handledTrack: string | null = null;

  private setGig(patch: Partial<GigState>) {
    this.set({ gig: { ...this.state.gig, ...patch } });
  }

  /** Start loading each track's tone as it starts. Remembered for next time. */
  startFollowing() {
    this.bridge?.close();
    this.handledTrack = null;
    if (!this.state.settings.gigFollow) this.updateSettings({ gigFollow: true });
    this.bridge = connectBridge(
      (s) => this.onSnapshot(s),
      (bridge) => this.setGig({ bridge }),
    );
  }

  stopFollowing() {
    this.bridge?.close();
    this.bridge = null;
    this.updateSettings({ gigFollow: false });
    this.set({ gig: { bridge: 'off' } });
  }

  private onSnapshot(s: NowPlaying) {
    this.setGig({ nowPlaying: s });
    if (!s.running || s.state !== 'playing' || !(s.title || s.file)) return;
    const id = `${s.index}|${s.artist ?? ''}|${s.title}`;
    if (id === this.handledTrack) return;
    this.handledTrack = id;
    void this.applyTrack(parseTrack(s), s.changedAt);
  }

  /** Find the track's tone for the guitar being played and load it into the edit buffer. */
  private async applyTrack(track: Track, changedAt?: number) {
    const { recipe, doubt, otherGuitar } = findTone(track, this.state.library, this.guitar.id, this.state.settings.trackLinks);
    // No tone for this track: a known sound (the clean preset by default) instead of whatever the last song left.
    const fallback = recipe ? undefined : noMatchTone(this.guitar, this.state.settings.noMatchTone, this.state.settings.presetEdits);
    this.setGig({ track, toneId: recipe?.id, toneDoubt: doubt, otherGuitarToneId: otherGuitar?.id, fallbackId: fallback?.id, lastSwitchMs: undefined });
    const tone = recipe ?? fallback;
    if (!tone || this.state.recipe?.id === tone.id) return;
    const sent = await this.loadRecipe(tone);
    if (sent && changedAt) this.setGig({ lastSwitchMs: Date.now() - changedAt });
  }

  /** Always use this tone for this track with the guitar being played (null = back to automatic). */
  linkTrack(key: string, recipeId: string | null) {
    const trackLinks = { ...this.state.settings.trackLinks };
    // A link from before links were per guitar moves to the guitar its tone is for.
    const legacy = trackLinks[key];
    if (legacy) {
      delete trackLinks[key];
      const r = this.state.library.find((x) => x.id === legacy);
      if (r) trackLinks[linkKey(recipeGuitarId(r), key)] = legacy;
    }
    const k = linkKey(this.guitar.id, key);
    if (recipeId) trackLinks[k] = recipeId;
    else delete trackLinks[k];
    this.updateSettings({ trackLinks });
    const track = this.state.gig.track;
    if (track?.key === key) void this.applyTrack(track);
  }

  /** Past edits made with the guitar being played now (habits differ per guitar). */
  learned(guitarId = this.guitar.id) {
    return learnedEdits(this.state.library.filter((r) => recipeGuitarId(r) === guitarId));
  }

  // ----- playlist: which songs have a tone, and making the missing ones -----

  /** Open a .m3u / .m3u8; it is remembered until closed. */
  openPlaylist(name: string, bytes: ArrayBuffer) {
    const entries = parseM3u(decodePlaylist(bytes));
    if (!entries.length) return this.toast(`No songs found in ${name}.`, 'error');
    this.updateSettings({ playlist: { name: name.replace(/.m3u8?$/i, ''), entries } });
    this.set({ playlistJob: undefined });
  }

  closePlaylist() {
    this.stopTones = true;
    this.updateSettings({ playlist: undefined });
    this.set({ playlistJob: undefined });
  }

  private stopTones = false;

  /**
   * Make a tone with the AI for every playlist song that has none, for every guitar, one after the other. Each one is saved
   * to the Library as soon as it is made, so stopping (or an error) keeps what is done and running it again picks up the rest.
   */
  async makeMissingTones() {
    const { playlist, guitars, ai, trackLinks } = this.state.settings;
    if (!playlist || this.state.playlistJob?.running) return;
    if (!ai.apiKey) return this.toast('Add an API key in Settings to make tones.', 'error');
    const ids = guitars.map((g) => g.id);
    const todo = missingTones(playlistRows(playlistTracks(playlist.entries), this.state.library, ids, trackLinks), ids);
    const job: PlaylistJob = { running: true, done: 0, total: todo.length, failed: [] };
    this.stopTones = false;
    let failedInARow = 0;
    for (const { track, guitarId } of todo) {
      if (this.stopTones) break;
      const guitar = guitars.find((g) => g.id === guitarId)!;
      const song = songName(track);
      this.set({ playlistJob: { ...job, current: `${song} · ${guitar.name}` } });
      try {
        const { recipe } = await generateTone({ song, artist: track.artist }, { ai: this.state.settings.ai, guitar, rig: this.state.settings.rig, learned: this.learned(guitarId) });
        await library.put(recipe);
        await this.refreshLibrary();
        job.done++;
        failedInARow = 0;
      } catch (e) {
        job.failed.push(`${song} (${guitar.name}): ${(e as Error).message}`);
        // Twice in a row is the key, the credit or the connection, not the song: stop rather than fail every song.
        if (++failedInARow >= 2) break;
      }
    }
    job.running = false;
    if (this.state.settings.playlist === playlist) this.set({ playlistJob: { ...job } });
    this.toast(`Made ${job.done} of ${job.total} tones${job.failed.length ? `, ${job.failed.length} failed` : ''}`, job.failed.length ? 'error' : 'ok');
  }

  stopMakingTones() {
    this.stopTones = true;
  }

  // ----- MIDI -----

  async scanPorts() {
    try {
      const access = await getMidiAccess();
      const update = () => {
        this.set({ ports: listPortPairs(access) });
        this.followCable();
      };
      access.onstatechange = update;
      update();
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /**
   * On start: back on the cable used last time, so a page Android or Chrome reloaded is ready again.
   * Only when MIDI is already allowed, so opening the app never starts with a permission prompt.
   */
  async resumeMidi() {
    if (!this.state.settings.lastPortName || !('requestMIDIAccess' in navigator)) return;
    try {
      const permission = await navigator.permissions.query({ name: 'midi', sysex: true } as PermissionDescriptor);
      if (permission.state !== 'granted') return;
    } catch {
      return;
    }
    await this.scanPorts();
  }

  /** The ports changed: drop the cable if it was unplugged, and connect to the last one used when it is (back) in. */
  private followCable() {
    const { ports, conn, settings } = this.state;
    if (this.port && !ports.some((p) => p.id === this.port!.id)) {
      this.disconnect();
      this.toast('MIDI cable unplugged. The app reconnects when it is back.', 'error');
    }
    if (conn.status !== 'disconnected' || this.stayDisconnected) return;
    const last = ports.find((p) => p.name === settings.lastPortName);
    if (last) void this.connect(last);
  }

  async connect(target: PortPair | 'virtual') {
    this.disconnect();
    this.stayDisconnected = false;
    this.set({ conn: { status: 'connecting' } });
    try {
      let connection;
      if (target === 'virtual') {
        this.virtual = new VirtualTonelab(this.state.settings.midiChannel);
        connection = this.virtual;
      } else {
        connection = openWebMidi(await getMidiAccess(), target);
        this.port = target;
      }
      const client = new TonelabClient(connection, this.state.settings.midiChannel);
      this.client = client;
      this.offs.push(client.on('log', (e: LogEntry) => this.set({ log: [...this.state.log.slice(-199), e] })));
      this.offs.push(client.on('parameterChange', (m: { id: number; sub: number; value: number }) => this.onPedalParam(m.id, m.sub, m.value)));
      this.offs.push(
        client.on('modeChange', (m: { program: number }) => {
          this.set({ slot: m.program, lastFromPedal: `Program ${programLabel(m.program)} selected`, baseline: null, recipe: null });
          void this.readEditBuffer();
        }),
      );
      let version: string | undefined;
      try {
        const reply = await client.inquire();
        version = reply.version;
        if (reply.channel !== this.state.settings.midiChannel) this.updateSettings({ midiChannel: reply.channel });
      } catch (e) {
        // Some setups don't answer the universal inquiry; fall back to the configured channel.
        client.channel = this.state.settings.midiChannel;
        this.toast(`${(e as Error).message} Trying channel ${client.channel + 1}.`, 'info');
      }
      const program = await client.requestCurrentProgram();
      let mode;
      try {
        mode = await client.requestMode();
      } catch {
        mode = undefined;
      }
      let global;
      try {
        global = await client.requestGlobal();
      } catch {
        global = undefined;
      }
      this.set({
        conn: { status: 'connected', name: connection.name, virtual: connection.virtual, version },
        program,
        baseline: null,
        recipe: null,
        slot: mode?.program,
        global,
      });
      if (target !== 'virtual') this.updateSettings({ lastPortName: target.name });
      if (global && global.outputSelect !== this.state.settings.rig.output) {
        this.toast(`The pedal's Output Select is ${global.outputSelect}, but your rig is set to ${this.state.settings.rig.output}. Change it on the pedal (GLOBAL) or in Settings.`, 'error');
      } else if (global && !global.sysexOut) {
        this.toast('SYEX OUT is off on the pedal: turning its knobs will not update this screen. Turn it on under GLOBAL.', 'info');
      } else {
        this.toast(`Connected to ${connection.name}`, 'ok');
      }
    } catch (e) {
      this.set({ conn: { status: 'error', error: (e as Error).message } });
      this.toast((e as Error).message, 'error');
      this.disconnect(true);
    }
  }

  disconnect(keepStatus = false) {
    for (const off of this.offs) off();
    this.offs = [];
    this.client?.close();
    this.client = null;
    this.virtual = null;
    this.port = null;
    if (!keepStatus) this.set({ conn: { status: 'disconnected' } });
  }

  /** The Disconnect button: stays disconnected, even when the cable is plugged in again. */
  disconnectByUser() {
    this.stayDisconnected = true;
    this.disconnect();
  }

  get connected() {
    return this.state.conn.status === 'connected' && !!this.client;
  }

  async readEditBuffer() {
    if (!this.client) return;
    try {
      this.set({ program: await this.client.requestCurrentProgram() });
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  private onPedalParam(id: number, sub: number, value: number) {
    const ref = controlFromAddress(this.state.program, id, sub);
    if (!ref) {
      this.set({ lastFromPedal: `Parameter ${id},${sub} = ${value}` });
      return;
    }
    const program = write(this.state.program, ref, value);
    this.set({ program, lastFromPedal: describeRef(ref, value) });
    // An effect type change reshapes that slot's parameters: re-read to stay exact.
    if (ref.kind === 'effectType') void this.readEditBuffer();
  }

  // ----- editing -----

  /** Change one control on screen and, when connected, on the pedal. */
  setControl(ref: ControlRef, raw: number, opts: { final?: boolean } = {}) {
    const program = write(this.state.program, ref, raw);
    if (read(program, ref) === read(this.state.program, ref) && !opts.final) return;
    this.set({ program });
    if (!this.client) return;
    const key = JSON.stringify(ref);
    const now = performance.now();
    if (opts.final || now - (this.lastSend.get(key) ?? 0) > 25) {
      this.lastSend.set(key, now);
      this.client.setControl(program, ref, read(program, ref));
      if (ref.kind === 'effectType') void this.client.sendProgram(program).catch(() => undefined);
    }
  }

  /** Swap channel A and B (see swapChannels) and send the result to the edit buffer. */
  async swapChannels() {
    const program = swapChannels(this.state.program);
    this.set({ program });
    if (!this.client) return;
    try {
      await this.client.sendProgram(program);
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }

  /** Load a recipe: build the program from it and send it to the edit buffer. */
  /** Puts a tone in the edit buffer (nothing is stored). Resolves true once the pedal confirmed it. */
  async loadRecipe(recipe: ToneRecipe): Promise<boolean> {
    const { bytes, warnings } = applyRecipe(recipe.pedal, this.state.program);
    this.set({ program: bytes, baseline: bytes, recipe });
    if (warnings.length) this.toast(`Adjusted: ${warnings.join(' ')}`, 'info');
    if (!this.client) {
      this.toast('Not connected: the tone is on screen only. Connect under MIDI to send it.', 'info');
      return false;
    }
    try {
      await this.client.sendProgram(bytes);
      this.toast(`Loaded "${recipe.pedal.name}" into the pedal (not stored)`, 'ok');
      return true;
    } catch (e) {
      this.toast((e as Error).message, 'error');
      return false;
    }
  }

  backToRecipe() {
    if (this.state.recipe) void this.loadRecipe(this.state.recipe);
  }

  async saveRecipe(recipe: ToneRecipe) {
    await library.put(recipe);
    await this.refreshLibrary();
  }

  /**
   * Fine tune: the fast model (Haiku by default) adjusts the tone as it is on the pedal now, knob
   * changes included. The result is saved to the library and loaded, ready for the next adjustment.
   */
  async fineTune(instruction: string, onStatus?: (s: string | null) => void): Promise<EngineResult> {
    const { ai, rig } = this.state.settings;
    if (!ai.apiKey) throw new Error('Add an API key in Settings to fine tune.');
    if (this.client) await this.readEditBuffer();
    const pedal = readRecipe(this.state.program);
    const parent = this.state.recipe;
    const current: ToneRecipe = parent
      ? { ...parent, pedal }
      : { id: newId(), createdAt: new Date().toISOString(), source: 'captured', request: { song: pedal.name }, pedal, guitar: defaultSetup(this.guitar.kind), guitarId: this.guitar.id };
    const result = await refineTone(current, instruction, { ai, guitar: this.guitar, rig, learned: this.learned(), onStatus });
    await this.saveRecipe(result.recipe);
    await this.loadRecipe(result.recipe);
    return result;
  }

  /** "Save my version": store the current panel as an edited recipe linked to the loaded one. */
  async saveMyVersion() {
    if (this.client) await this.readEditBuffer();
    const pedal = readRecipe(this.state.program);
    const parent = this.state.recipe;
    if (parent && isPreset(parent.id)) return this.savePresetVersion(parent, pedal);
    const recipe: ToneRecipe = {
      id: newId(),
      createdAt: new Date().toISOString(),
      source: parent ? 'edited' : 'captured',
      parentId: parent?.source === 'ai' ? parent.id : parent?.parentId,
      request: parent?.request ?? { song: pedal.name },
      original: parent?.original,
      pedal,
      guitar: parent?.guitar ?? defaultSetup(this.guitar.kind),
      guitarId: parent ? recipeGuitarId(parent) : this.guitar.id,
      guitarName: parent ? parent.guitarName : this.guitar.name,
      tips: parent?.tips,
      why: parent?.why,
      confidence: parent?.confidence,
      warnings: parent?.warnings,
      sources: parent?.sources,
      model: parent?.model,
    };
    if (parent && !this.state.library.some((r) => r.id === parent.id)) await library.put(parent);
    await this.saveRecipe(recipe);
    this.set({ recipe, baseline: this.state.program });
    this.toast('Saved your version to the library', 'ok');
  }

  /** A quick preset edited on the panel replaces that preset for the guitar being played (it stays out of the Library). */
  private savePresetVersion(preset: ToneRecipe, pedal: ToneRecipe['pedal']) {
    const g = this.guitar;
    const recipe: ToneRecipe = { ...preset, createdAt: new Date().toISOString(), source: 'edited', pedal, guitarId: g.id, guitarName: g.name };
    this.updateSettings({ presetEdits: { ...this.state.settings.presetEdits, [presetKey(g.id, preset.id)]: recipe } });
    this.set({ recipe, baseline: this.state.program });
    this.toast(`Saved your version of the ${pedal.name} preset`, 'ok');
  }

  /** Level match: keeps a tone's new channel volumes, in place in the Library or as the player's version of a preset. */
  async saveLevels(recipe: ToneRecipe) {
    if (!isPreset(recipe.id)) return this.saveRecipe(recipe);
    const g = this.guitar;
    const mine: ToneRecipe = { ...recipe, createdAt: new Date().toISOString(), source: 'edited', guitarId: g.id, guitarName: g.name };
    this.updateSettings({ presetEdits: { ...this.state.settings.presetEdits, [presetKey(g.id, recipe.id)]: mine } });
  }

  /** Back to the preset as it ships with the app, for the guitar being played, and load it. */
  restorePreset(id: string) {
    const presetEdits = { ...this.state.settings.presetEdits };
    delete presetEdits[presetKey(this.guitar.id, id)];
    this.updateSettings({ presetEdits });
    const original = presetsFor(this.guitar).find((r) => r.id === id);
    if (original) void this.loadRecipe(original);
  }

  async backupAll(download: (name: string, text: string) => void) {
    if (!this.client) return this.toast('Connect to the pedal first.', 'error');
    try {
      this.toast('Reading every program… do not touch the pedal.', 'info');
      const b = await this.client.backupAll();
      await backups.put(b);
      download(`tonelab-se-backup-${b.createdAt.slice(0, 19).replace(/[:T]/g, '-')}.json`, JSON.stringify(b, null, 1));
      this.toast('Backup saved (in the app and as a download)', 'ok');
    } catch (e) {
      this.toast((e as Error).message, 'error');
    }
  }
}

function describeRef(ref: ControlRef, value: number): string {
  switch (ref.kind) {
    case 'ampParam':
      return `${ref.key} ${ref.ch} → ${(value / (ref.key === 'nrSens' ? 5 : 10)).toFixed(1)}`;
    case 'effectParam':
      return `${ref.slot} ${ref.key} → ${value}`;
    case 'status':
      return `${ref.key} ${value ? 'on' : 'off'}`;
    default:
      return `${ref.kind} → ${value}`;
  }
}

export const store = new Store();

export function useStore<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}
