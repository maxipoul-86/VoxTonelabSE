// A MIDI connection is one input + one output. It is either a real Web MIDI port pair
// (the USB-MIDI cable) or the in-app virtual Tonelab used for testing without hardware.

export interface MidiConnection {
  readonly id: string;
  readonly name: string;
  readonly virtual: boolean;
  send(bytes: Uint8Array): void;
  /** Returns an unsubscribe function. */
  onMessage(listener: (bytes: Uint8Array) => void): () => void;
  close(): void;
}

export interface PortPair {
  id: string;
  name: string;
  inputId: string;
  outputId: string;
}

export function webMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
}

let access: MIDIAccess | undefined;

/** Asks for MIDI access with SysEx (the browser shows a permission prompt the first time). */
export async function getMidiAccess(): Promise<MIDIAccess> {
  if (access) return access;
  if (!webMidiSupported()) throw new Error('This browser has no Web MIDI. Use Chrome or Edge (desktop or Android).');
  access = await navigator.requestMIDIAccess({ sysex: true });
  return access;
}

/** The part of a MIDI port the pairing reads (a MIDIInput or MIDIOutput). */
export interface PortInfo {
  id: string;
  name?: string | null;
  manufacturer?: string | null;
  state?: string;
}

/** What listPortPairs reads from a MIDIAccess. */
export interface PortSource {
  inputs: { values(): Iterable<PortInfo> };
  outputs: { values(): Iterable<PortInfo> };
}

/** A port name without case and direction words: "UM-ONE MIDI OUT 1" -> "um-one midi 1". */
const plainName = (name?: string | null) =>
  (name ?? '')
    .toLowerCase()
    .replace(/\b(in|out|input|output|port)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Pairs each input with its output (a USB-MIDI cable shows up as both). Android can name the two directions
 * differently or add system ports, so after the exact name it tries the name without direction words, then
 * the same maker with one name inside the other, then a lone input with a lone output.
 */
export function listPortPairs(a: PortSource): PortPair[] {
  const inputs = Array.from(a.inputs.values());
  const outputs = Array.from(a.outputs.values());
  const sameMaker = (x: PortInfo, y: PortInfo) => !x.manufacturer || !y.manufacturer || x.manufacturer === y.manufacturer;
  const pairs: PortPair[] = [];
  for (const input of inputs) {
    const name = plainName(input.name);
    const output =
      outputs.find((o) => o.name === input.name) ??
      outputs.find((o) => name && plainName(o.name) === name) ??
      outputs.find((o) => {
        const other = plainName(o.name);
        return name && other && sameMaker(input, o) && (other.includes(name) || name.includes(other));
      }) ??
      (inputs.length === 1 && outputs.length === 1 ? outputs[0] : undefined);
    if (output) pairs.push({ id: `${input.id}|${output.id}`, name: input.name || output.name || 'MIDI port', inputId: input.id, outputId: output.id });
  }
  return pairs;
}

/** Every port Chrome reports, for the MIDI screen's "What Chrome sees". */
export interface SeenPorts {
  inputs: { name: string; manufacturer: string; state: string }[];
  outputs: { name: string; manufacturer: string; state: string }[];
}

export function seenPorts(a: PortSource): SeenPorts {
  const list = (ports: Iterable<PortInfo>) => Array.from(ports, (p) => ({ name: p.name || '(no name)', manufacturer: p.manufacturer || '', state: p.state || '' }));
  return { inputs: list(a.inputs.values()), outputs: list(a.outputs.values()) };
}

export function openWebMidi(a: MIDIAccess, pair: PortPair): MidiConnection {
  const input = a.inputs.get(pair.inputId);
  const output = a.outputs.get(pair.outputId);
  if (!input || !output) throw new Error(`MIDI port "${pair.name}" is no longer available.`);
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const handler = (e: MIDIMessageEvent) => {
    if (!e.data) return;
    const data = new Uint8Array(e.data);
    for (const l of listeners) l(data);
  };
  input.addEventListener('midimessage', handler as EventListener);
  return {
    id: pair.id,
    name: pair.name,
    virtual: false,
    send: (bytes) => output.send(bytes),
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      input.removeEventListener('midimessage', handler as EventListener);
      listeners.clear();
    },
  };
}
