import { clamp } from './noise';

export type AudioEnvironment = 'space' | 'clouds' | 'valley' | 'walking' | 'letter' | 'ending';

/**
 * Procedural spatial Web Audio API soundscape generator.
 * Produces zero external audio dependencies, instant startup on user gesture,
 * smooth environmental transitions, spatialized birdsong, proximity bees,
 * gait-synced grassy footsteps, and tactile letterbox SFX.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private spaceGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private grassGain: GainNode | null = null;
  private grassFilter: BiquadFilterNode | null = null;
  private beeGain: GainNode | null = null;
  private beePanner: StereoPannerNode | null = null;
  private beeOsc: OscillatorNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private currentEnv: AudioEnvironment = 'space';
  private nextBirdTime = 0;

  public async init(): Promise<void> {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.createAudioGraph();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async createAudioGraph(): Promise<void> {

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.72;
    this.masterGain.connect(this.ctx.destination);

    // Create 4-second looping pink/brown filtered noise buffer
    const sr = this.ctx.sampleRate;
    const len = sr * 4;
    this.noiseBuffer = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = this.noiseBuffer.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.015) * 0.65;
      }
    }

    // 1. Ethereal Celestial Space Pad (D3 + A3 + E4 warm harmonics)
    this.spaceGain = this.ctx.createGain();
    this.spaceGain.gain.value = 0.14;
    const spaceFilter = this.ctx.createBiquadFilter();
    spaceFilter.type = 'lowpass';
    spaceFilter.frequency.value = 440;
    this.spaceGain.connect(spaceFilter);
    spaceFilter.connect(this.masterGain);

    const spaceNotes = [146.83, 220.0, 293.66, 329.63];
    for (const freq of spaceNotes) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.value = freq < 200 ? 0.32 : 0.16;
      osc.connect(g);
      g.connect(this.spaceGain);
      osc.start();
    }

    // 2. Atmospheric Wind Layer (cloud rush & open valley breeze)
    const windSource = this.ctx.createBufferSource();
    windSource.buffer = this.noiseBuffer;
    windSource.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 220;
    this.windFilter.Q.value = 0.7;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.0;

    windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSource.start();

    // 3. Soft Grass Rustling Layer (higher frequency breeze through flowers)
    const grassSource = this.ctx.createBufferSource();
    grassSource.buffer = this.noiseBuffer;
    grassSource.loop = true;

    this.grassFilter = this.ctx.createBiquadFilter();
    this.grassFilter.type = 'highpass';
    this.grassFilter.frequency.value = 1250;

    this.grassGain = this.ctx.createGain();
    this.grassGain.gain.value = 0.0;

    grassSource.connect(this.grassFilter);
    this.grassFilter.connect(this.grassGain);
    this.grassGain.connect(this.masterGain);
    grassSource.start();

    // 4. Proximity Spatial Bee / Insect Hum
    this.beeOsc = this.ctx.createOscillator();
    this.beeOsc.type = 'sawtooth';
    this.beeOsc.frequency.value = 148;

    const beeFilter = this.ctx.createBiquadFilter();
    beeFilter.type = 'bandpass';
    beeFilter.frequency.value = 290;
    beeFilter.Q.value = 2.4;

    this.beeGain = this.ctx.createGain();
    this.beeGain.gain.value = 0.0;

    this.beePanner = this.ctx.createStereoPanner();
    this.beePanner.pan.value = 0;

    this.beeOsc.connect(beeFilter);
    beeFilter.connect(this.beeGain);
    this.beeGain.connect(this.beePanner);
    this.beePanner.connect(this.masterGain);
    this.beeOsc.start();

    this.nextBirdTime = this.ctx.currentTime + 1.5;
    this.initialized = true;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, now, 0.15);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public resetForReplay(): void {
    this.currentEnv = 'space';
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.spaceGain?.gain.setTargetAtTime(0.16, now, 0.35);
    this.windGain?.gain.setTargetAtTime(0.02, now, 0.35);
    this.grassGain?.gain.setTargetAtTime(0.0, now, 0.25);
    this.beeGain?.gain.setTargetAtTime(0.0, now, 0.2);
    this.nextBirdTime = now + 2.0;
  }

  public update(
    env: AudioEnvironment,
    time: number,
    cloudImmersion: number,
    nearestBeeDist: number,
    nearestBeePan: number,
  ): void {
    this.currentEnv = env;
    if (!this.initialized || !this.ctx || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;

    // Modulate wind gusts organically with three incommensurate slow waves (no obvious loop)
    const gustRaw =
      0.46 +
      0.24 * Math.sin(time * 0.39) +
      0.18 * Math.cos(time * 0.23 + 0.9) +
      0.12 * Math.sin(time * 0.13 + 2.1);
    const gust = clamp(gustRaw, 0.0, 1.0);

    if (this.spaceGain && this.windGain && this.windFilter && this.grassGain) {
      if (env === 'space') {
        this.spaceGain.gain.setTargetAtTime(0.16, now, 0.4);
        this.windGain.gain.setTargetAtTime(0.025, now, 0.4);
        this.windFilter.frequency.setTargetAtTime(160, now, 0.4);
        this.grassGain.gain.setTargetAtTime(0.0, now, 0.3);
      } else if (env === 'clouds') {
        this.spaceGain.gain.setTargetAtTime(0.03 * (1 - cloudImmersion), now, 0.5);
        this.windGain.gain.setTargetAtTime(0.14 + cloudImmersion * 0.22, now, 0.25);
        this.windFilter.frequency.setTargetAtTime(240 + cloudImmersion * 380, now, 0.25);
        this.grassGain.gain.setTargetAtTime(0.015, now, 0.5);
      } else if (env === 'letter') {
        // Serene, hushed valley breeze while reading the personal letter
        this.spaceGain.gain.setTargetAtTime(0.0, now, 0.8);
        this.windGain.gain.setTargetAtTime(0.042 + gust * 0.032, now, 0.6);
        this.windFilter.frequency.setTargetAtTime(200 + gust * 130, now, 0.6);
        this.grassGain.gain.setTargetAtTime(0.014 + gust * 0.018, now, 0.6);
        this.grassFilter?.frequency.setTargetAtTime(1180 + gust * 380, now, 0.6);
      } else if (env === 'ending') {
        // Gentle quiet valley stillness for the emotional ending pause
        this.spaceGain.gain.setTargetAtTime(0.055, now, 1.2);
        this.windGain.gain.setTargetAtTime(0.038 + gust * 0.028, now, 0.6);
        this.windFilter.frequency.setTargetAtTime(195 + gust * 120, now, 0.6);
        this.grassGain.gain.setTargetAtTime(0.014 + gust * 0.016, now, 0.6);
        this.grassFilter?.frequency.setTargetAtTime(1180 + gust * 380, now, 0.6);
      } else {
        // Valley & walking
        this.spaceGain.gain.setTargetAtTime(0.0, now, 0.8);
        const breezeGain = 0.062 + gust * 0.054;
        this.windGain.gain.setTargetAtTime(breezeGain, now, 0.38);
        this.windFilter.frequency.setTargetAtTime(215 + gust * 195, now, 0.38);
        this.grassGain.gain.setTargetAtTime(0.024 + gust * 0.034, now, 0.38);
        this.grassFilter?.frequency.setTargetAtTime(1150 + gust * 480, now, 0.42);
      }
    }

    // Spatial proximity bee hum
    if (this.beeGain && this.beePanner && this.beeOsc) {
      if (env === 'valley' || env === 'walking') {
        const proximity = clamp(1 - (nearestBeeDist - 0.8) / 5.5, 0, 1);
        this.beeGain.gain.setTargetAtTime(proximity * proximity * 0.042, now, 0.12);
        this.beePanner.pan.setTargetAtTime(clamp(nearestBeePan, -1, 1), now, 0.1);
        this.beeOsc.frequency.setTargetAtTime(144 + Math.sin(time * 9.5) * 9, now, 0.08);
      } else {
        this.beeGain.gain.setTargetAtTime(0, now, 0.2);
      }
    }

    // Organic spaced alpine birdsong (soft scarce distant calls during letter reading and ending)
    if ((env === 'valley' || env === 'walking' || env === 'letter' || env === 'ending') && now >= this.nextBirdTime) {
      const quietMode = env === 'letter' || env === 'ending';
      const isDistant = quietMode ? true : Math.random() < 0.62;
      this.playBirdCall(isDistant, quietMode ? 0.55 : 1.0);
      const baseGap = quietMode
        ? 9.0 + Math.random() * 7.0
        : isDistant
          ? 3.8 + Math.random() * 4.4
          : 4.8 + Math.random() * 5.2;
      this.nextBirdTime = now + baseGap;
    }
  }

  private playBirdCall(isDistant: boolean, levelScale = 1.0): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = (Math.random() * 2 - 1) * (isDistant ? 0.92 : 0.65);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = isDistant ? 2200 + Math.random() * 500 : 4800 + Math.random() * 800;

    panner.connect(filter);
    filter.connect(this.masterGain);

    const isWarble = Math.random() < 0.45;
    const noteCount = isWarble ? 3 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 2);
    const baseFreq = isDistant ? 2050 + Math.random() * 850 : 2450 + Math.random() * 1350;
    const baseVol = (isDistant ? 0.015 : 0.032) * levelScale;

    let cursor = now;
    for (let i = 0; i < noteCount; i++) {
      const dur = isWarble ? 0.068 + Math.random() * 0.06 : 0.095 + Math.random() * 0.1;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';

      const f0 = baseFreq * (0.9 + Math.random() * 0.24);
      const fPeak = f0 * (Math.random() < 0.55 ? 1.12 + Math.random() * 0.12 : 0.88 - Math.random() * 0.08);
      const fEnd = fPeak * (Math.random() < 0.5 ? 0.92 : 1.06);
      osc.frequency.setValueAtTime(f0, cursor);
      osc.frequency.exponentialRampToValueAtTime(fPeak, cursor + dur * 0.52);
      osc.frequency.exponentialRampToValueAtTime(fEnd, cursor + dur);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, cursor);
      env.gain.linearRampToValueAtTime(baseVol, cursor + dur * 0.28);
      env.gain.exponentialRampToValueAtTime(0.0001, cursor + dur);

      osc.connect(env);
      env.connect(panner);
      osc.start(cursor);
      osc.stop(cursor + dur + 0.02);

      cursor += dur + (isWarble ? 0.032 + Math.random() * 0.04 : 0.055 + Math.random() * 0.075);
    }
  }

  public triggerFootstep(isLeft: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = isLeft ? -0.18 : 0.18;
    panner.connect(this.masterGain);

    // 1. Soft grassy earth thud
    const thud = this.ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(86, now);
    thud.frequency.exponentialRampToValueAtTime(42, now + 0.09);

    const thudGain = this.ctx.createGain();
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.052, now + 0.015);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    thud.connect(thudGain);
    thudGain.connect(panner);
    thud.start(now);
    thud.stop(now + 0.12);

    // 2. Crisp meadow grass brush
    const brush = this.ctx.createBufferSource();
    brush.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2400 + Math.random() * 700;
    filter.Q.value = 1.2;

    const brushGain = this.ctx.createGain();
    brushGain.gain.setValueAtTime(0.001, now);
    brushGain.gain.linearRampToValueAtTime(0.042, now + 0.03);
    brushGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);

    brush.connect(filter);
    filter.connect(brushGain);
    brushGain.connect(panner);
    brush.start(now, Math.random() * 2.5, 0.2);
  }

  public playLetterboxOpen(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;

    // Brass latch click
    const latch = this.ctx.createOscillator();
    latch.type = 'triangle';
    latch.frequency.setValueAtTime(920, now);
    latch.frequency.exponentialRampToValueAtTime(310, now + 0.06);

    const latchGain = this.ctx.createGain();
    latchGain.gain.setValueAtTime(0.07, now);
    latchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);

    latch.connect(latchGain);
    latchGain.connect(this.masterGain);
    latch.start(now);
    latch.stop(now + 0.08);

    // Soft vintage hinge creak
    const hinge = this.ctx.createOscillator();
    hinge.type = 'sawtooth';
    hinge.frequency.setValueAtTime(215, now + 0.18);
    hinge.frequency.linearRampToValueAtTime(175, now + 0.55);
    hinge.frequency.linearRampToValueAtTime(195, now + 0.85);

    const hingeFilter = this.ctx.createBiquadFilter();
    hingeFilter.type = 'bandpass';
    hingeFilter.frequency.value = 640;
    hingeFilter.Q.value = 4.5;

    const hingeGain = this.ctx.createGain();
    hingeGain.gain.setValueAtTime(0.0001, now + 0.18);
    hingeGain.gain.linearRampToValueAtTime(0.025, now + 0.28);
    hingeGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.92);

    hinge.connect(hingeFilter);
    hingeFilter.connect(hingeGain);
    hingeGain.connect(this.masterGain);
    hinge.start(now + 0.18);
    hinge.stop(now + 0.95);
  }

  public playPaperUnfold(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    const paper = this.ctx.createBufferSource();
    paper.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1850, now);
    filter.frequency.linearRampToValueAtTime(3200, now + 0.45);
    filter.Q.value = 0.9;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.08);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.82);

    paper.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    paper.start(now, Math.random() * 2, 0.9);
  }

  public getEnvironment(): AudioEnvironment {
    return this.currentEnv;
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
