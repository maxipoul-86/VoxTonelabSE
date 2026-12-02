// The tablet's microphone for Level match: raw sound (no automatic gain, noise or echo filtering, which would
// even out the very differences being measured), K-weighted like ITU-R BS.1770, cut into 50 ms blocks.

import { blockDb } from './loudness';

const BLOCK_MS = 50;

export class Meter {
  private stream?: MediaStream;
  private ctx?: AudioContext;
  private weighted?: AnalyserNode;
  private raw?: AnalyserNode;

  /** Asks for the microphone the first time; keeps it open until close(). */
  async open() {
    if (this.ctx) return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(this.stream);
    // K-weighting: a low cut and the +4 dB treble shelf of the human head.
    const lowCut = ctx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.value = 60;
    lowCut.Q.value = 0.5;
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 1500;
    shelf.gain.value = 4;
    this.weighted = ctx.createAnalyser();
    this.raw = ctx.createAnalyser();
    this.weighted.fftSize = this.raw.fftSize = 2048;
    source.connect(lowCut).connect(shelf).connect(this.weighted);
    source.connect(this.raw);
    this.ctx = ctx;
  }

  /**
   * Records for ms: each block's mean square, the highest sample (1 = full scale) and whether the microphone clipped.
   * onLevel gets each block's dB for the on-screen meter.
   */
  async record(ms: number, onLevel?: (db: number) => void): Promise<{ blocks: number[]; peak: number; clipped: boolean }> {
    await this.open();
    await this.ctx!.resume();
    const weighted = new Float32Array(this.weighted!.fftSize);
    const raw = new Float32Array(this.raw!.fftSize);
    const blocks: number[] = [];
    let peak = 0;
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        this.weighted!.getFloatTimeDomainData(weighted);
        this.raw!.getFloatTimeDomainData(raw);
        let sum = 0;
        for (const x of weighted) sum += x * x;
        for (const x of raw) peak = Math.max(peak, Math.abs(x));
        blocks.push(sum / weighted.length);
        onLevel?.(blockDb(sum / weighted.length));
      }, BLOCK_MS);
      setTimeout(() => {
        clearInterval(timer);
        resolve({ blocks, peak, clipped: peak >= 0.99 });
      }, ms);
    });
  }

  close() {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    void this.ctx?.close();
    this.stream = this.ctx = this.weighted = this.raw = undefined;
  }
}
