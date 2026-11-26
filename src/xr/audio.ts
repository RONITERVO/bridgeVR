import type { MaterialId, VehicleType } from '../core/types';

/**
 * Zero-asset Procedural Web Audio Engine for Bridge VR.
 * Synthesizes:
 *  - Vehicle-class-specific engine loops (E-bike electric hum, sedan, turbo sports, diesel semi, V8 monster)
 *  - Quadcopter 4-rotor spatial drone buzz
 *  - Structural wood creak / steel groan as bridge stress passes 60%
 *  - Dramatic beam SNAP / fracture cracks + water splashes + tablet tactile clicks + victory chord!
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private droneOsc: OscillatorNode | null = null;
  private droneGain: GainNode | null = null;
  private lastCreakMs = 0;
  muted = false;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    try {
      this.ctx = new AudioCtor();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.32;
      this.masterGain.connect(this.ctx.destination);

      // Continuous vehicle engine oscillator
      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 65;
      const engineFilter = this.ctx.createBiquadFilter();
      engineFilter.type = 'lowpass';
      engineFilter.frequency.value = 260;
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0;
      this.engineOsc.connect(engineFilter).connect(this.engineGain).connect(this.masterGain);
      this.engineOsc.start();

      // Continuous quadcopter drone hum
      this.droneOsc = this.ctx.createOscillator();
      this.droneOsc.type = 'triangle';
      this.droneOsc.frequency.value = 185;
      const droneFilter = this.ctx.createBiquadFilter();
      droneFilter.type = 'bandpass';
      droneFilter.frequency.value = 380;
      this.droneGain = this.ctx.createGain();
      this.droneGain.gain.value = 0;
      this.droneOsc.connect(droneFilter).connect(this.droneGain).connect(this.masterGain);
      this.droneOsc.start();
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.32, this.ctx.currentTime, 0.04);
    }
  }

  updateLoops(
    isDriving: boolean,
    vehicleType: VehicleType,
    speed: number,
    droneDeployed: boolean,
    droneDistance: number,
    peakStress: number,
  ): void {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;

    if (this.engineOsc && this.engineGain) {
      if (isDriving) {
        const baseFreq =
          vehicleType === 'bicycle'
            ? 210
            : vehicleType === 'semi' || vehicleType === 'truck' || vehicleType === 'bus'
              ? 44
              : vehicleType === 'monster'
                ? 52
                : vehicleType === 'sports'
                  ? 92
                  : 68;
        this.engineOsc.type = vehicleType === 'bicycle' ? 'sine' : 'sawtooth';
        this.engineOsc.frequency.setTargetAtTime(baseFreq + Math.abs(speed) * 9.5, now, 0.08);
        this.engineGain.gain.setTargetAtTime(vehicleType === 'bicycle' ? 0.06 : 0.16, now, 0.08);
      } else {
        this.engineGain.gain.setTargetAtTime(0, now, 0.1);
      }
    }

    if (this.droneOsc && this.droneGain) {
      if (droneDeployed) {
        const atten = Math.max(0.03, Math.min(0.14, 1.4 / Math.max(5, droneDistance)));
        this.droneOsc.frequency.setTargetAtTime(175 + Math.sin(now * 6) * 8, now, 0.06);
        this.droneGain.gain.setTargetAtTime(atten, now, 0.12);
      } else {
        this.droneGain.gain.setTargetAtTime(0, now, 0.1);
      }
    }

    // Structural creaking when bridge stress passes 62%!
    if (isDriving && peakStress > 0.62 && performance.now() - this.lastCreakMs > 340) {
      this.lastCreakMs = performance.now();
      this.playCreak(peakStress);
    }
  }

  playBuild(material: MaterialId): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    const isMetal = material === 'steel' || material === 'hydraulic' || material === 'cable' || material === 'reinforced_road';
    osc.type = isMetal ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isMetal ? 520 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(isMetal ? 180 : 120, now + 0.09);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  playErase(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.08);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playSnap(material: MaterialId): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Short filtered noise burst + low punch for an authentic beam SNAP!
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * 0.18), this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (data.length * 0.25));
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = material === 'steel' || material === 'cable' ? 1400 : 620;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.55, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    noise.connect(filt).connect(g).connect(this.masterGain);
    noise.start(now);
  }

  playSplash(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * 0.45), this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (data.length * 0.35));
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(900, now);
    filt.frequency.exponentialRampToValueAtTime(180, now + 0.42);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    src.connect(filt).connect(g).connect(this.masterGain);
    src.start(now);
  }

  playGogglesToggle(on: boolean): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(on ? 320 : 620, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 740 : 260, now + 0.16);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  playVictory(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = this.ctx.currentTime;
    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const t = now + i * 0.085;
      g.gain.setValueAtTime(0.2, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      osc.connect(g).connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  private playCreak(stress: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110 + stress * 90, now);
    osc.frequency.linearRampToValueAtTime(85 + stress * 50, now + 0.14);
    g.gain.setValueAtTime(Math.min(0.16, (stress - 0.55) * 0.35), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);
  }
}
