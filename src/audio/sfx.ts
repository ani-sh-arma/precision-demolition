import type { ChargeChannel, ChargeType, MaterialType } from '../types';

const CHANNEL_ARM_FREQS: readonly number[] = [660, 780, 920, 1080];
const NORMAL_FILTER_HZ = 20_000;
const SLOWMO_FILTER_HZ = 480;
const MAX_IMPACTS_PER_SEC = 10;
const MIN_IMPACT_INTERVAL_S = 0.055;
const MIN_GROAN_INTERVAL_S = 0.42;
const MIN_ALARM_INTERVAL_S = 0.45;
const SPEED_OF_SOUND = 340;

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function distAttenuation(distanceToCamera: number, rolloff = 0.022, floor = 0.14): number {
  const d = Math.max(0, distanceToCamera);
  return Math.max(floor, 1 / (1 + d * rolloff));
}

function speedOfSoundDelay(distanceToCamera: number, maxDelay = 0.18): number {
  return Math.min(maxDelay, Math.max(0, distanceToCamera) / SPEED_OF_SOUND);
}

/**
 * Pure procedural Web Audio API engine for Precision Demolition.
 * Generates all sound effects on the fly with zero external audio assets.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterFilter: BiquadFilterNode | null = null;
  private sfxBus: GainNode | null = null;

  private whiteNoise: AudioBuffer | null = null;
  private pinkNoise: AudioBuffer | null = null;
  private crackleNoise: AudioBuffer | null = null;

  private muted = false;
  private slowMo = false;
  private disposed = false;

  private lastGroanTime = -10;
  private lastAlarmTime = -10;
  private lastImpactTime = -10;
  private impactTimestamps: number[] = [];

  /**
   * Lazily creates and resumes the AudioContext on first user gesture.
   * Safe to call repeatedly from pointer/key handlers.
   */
  public unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return;

      const ctx = new Ctor();
      const sfxBus = ctx.createGain();
      sfxBus.gain.value = 1;

      const masterFilter = ctx.createBiquadFilter();
      masterFilter.type = 'lowpass';
      masterFilter.frequency.value = this.slowMo ? SLOWMO_FILTER_HZ : NORMAL_FILTER_HZ;
      masterFilter.Q.value = 0.7;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 14;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.16;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : 0.85;

      sfxBus.connect(masterFilter);
      masterFilter.connect(compressor);
      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.sfxBus = sfxBus;
      this.masterFilter = masterFilter;
      this.masterGain = masterGain;

      this.buildNoiseBuffers(ctx);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Ignore autoplay rejection until next direct user gesture.
      });
    }
  }

  public setSlowMo(active: boolean): void {
    if (this.slowMo === active) return;
    this.slowMo = active;
    if (!this.ctx || !this.masterFilter) return;

    const now = this.ctx.currentTime;
    const targetFreq = active ? SLOWMO_FILTER_HZ : NORMAL_FILTER_HZ;
    this.masterFilter.frequency.cancelScheduledValues(now);
    this.masterFilter.frequency.setTargetAtTime(targetFreq, now, active ? 0.095 : 0.075);
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.85, now, 0.02);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Crisp magnetic metallic clack followed by a channel-pitched electronic arming beep.
   */
  public playChargePlace(channel: ChargeChannel): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;
    const now = ctx.currentTime + 0.002;

    // 1. Magnetic snap noise burst
    if (this.whiteNoise) {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoise;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2400;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.28, now + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
      src.connect(hp);
      hp.connect(g);
      g.connect(bus);
      src.start(now, Math.random() * 0.5, 0.04);
    }

    // 2. Metallic body clack
    const clack = ctx.createOscillator();
    clack.type = 'triangle';
    clack.frequency.setValueAtTime(1480, now);
    clack.frequency.exponentialRampToValueAtTime(340, now + 0.036);
    const clackGain = ctx.createGain();
    clackGain.gain.setValueAtTime(0.001, now);
    clackGain.gain.linearRampToValueAtTime(0.22, now + 0.002);
    clackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    clack.connect(clackGain);
    clackGain.connect(bus);
    clack.start(now);
    clack.stop(now + 0.05);

    // Low magnetic seat thud
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(195, now);
    thud.frequency.exponentialRampToValueAtTime(68, now + 0.05);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.24, now);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    thud.connect(thudGain);
    thudGain.connect(bus);
    thud.start(now);
    thud.stop(now + 0.06);

    // 3. Electronic arming beep pitched by channel (660 / 780 / 920 / 1080 Hz)
    const beepFreq = CHANNEL_ARM_FREQS[channel] ?? 660;
    const beepStart = now + 0.055;
    const beep = ctx.createOscillator();
    beep.type = 'sine';
    beep.frequency.setValueAtTime(beepFreq, beepStart);
    const beepGain = ctx.createGain();
    beepGain.gain.setValueAtTime(0.001, beepStart);
    beepGain.gain.linearRampToValueAtTime(0.16, beepStart + 0.006);
    beepGain.gain.setValueAtTime(0.14, beepStart + 0.055);
    beepGain.gain.exponentialRampToValueAtTime(0.001, beepStart + 0.115);
    beep.connect(beepGain);
    beepGain.connect(bus);
    beep.start(beepStart);
    beep.stop(beepStart + 0.125);
  }

  /**
   * Short downward chirp plus soft mechanical detach click.
   */
  public playChargeRemove(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;
    const now = ctx.currentTime + 0.002;

    if (this.whiteNoise) {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoise;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1350;
      bp.Q.value = 1.8;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.16, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
      src.connect(bp);
      bp.connect(g);
      g.connect(bus);
      src.start(now, Math.random() * 0.4, 0.035);
    }

    const chirp = ctx.createOscillator();
    chirp.type = 'triangle';
    chirp.frequency.setValueAtTime(740, now + 0.01);
    chirp.frequency.exponentialRampToValueAtTime(290, now + 0.095);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now + 0.01);
    g.gain.linearRampToValueAtTime(0.15, now + 0.016);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.105);
    chirp.connect(g);
    g.connect(bus);
    chirp.start(now + 0.01);
    chirp.stop(now + 0.115);
  }

  /**
   * Tactile relay/plunger click. When final=true, produces a sharp ignition clack.
   */
  public playCountdownTick(final: boolean): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;
    const now = ctx.currentTime + 0.002;

    if (this.whiteNoise) {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoise;
      const bp = ctx.createBiquadFilter();
      bp.type = final ? 'bandpass' : 'highpass';
      bp.frequency.value = final ? 1850 : 2100;
      bp.Q.value = final ? 1.1 : 1.0;
      const g = ctx.createGain();
      g.gain.setValueAtTime(final ? 0.4 : 0.18, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + (final ? 0.055 : 0.025));
      src.connect(bp);
      bp.connect(g);
      g.connect(bus);
      src.start(now, Math.random() * 0.5, final ? 0.065 : 0.032);
    }

    const body = ctx.createOscillator();
    body.type = final ? 'square' : 'triangle';
    body.frequency.setValueAtTime(final ? 440 : 320, now);
    body.frequency.exponentialRampToValueAtTime(final ? 82 : 120, now + (final ? 0.08 : 0.035));
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.value = final ? 1600 : 1200;
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(final ? 0.28 : 0.16, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + (final ? 0.09 : 0.04));
    body.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(bus);
    body.start(now);
    body.stop(now + (final ? 0.1 : 0.045));

    const tone = ctx.createOscillator();
    tone.type = 'sine';
    const toneStart = final ? now + 0.015 : now;
    if (final) {
      tone.frequency.setValueAtTime(980, toneStart);
      tone.frequency.exponentialRampToValueAtTime(1320, toneStart + 0.065);
    } else {
      tone.frequency.setValueAtTime(540, toneStart);
    }
    const toneGain = ctx.createGain();
    toneGain.gain.setValueAtTime(0.001, toneStart);
    toneGain.gain.linearRampToValueAtTime(final ? 0.18 : 0.11, toneStart + 0.005);
    toneGain.gain.exponentialRampToValueAtTime(0.001, toneStart + (final ? 0.13 : 0.065));
    tone.connect(toneGain);
    toneGain.connect(bus);
    tone.start(toneStart);
    tone.stop(toneStart + (final ? 0.14 : 0.075));
  }

  /**
   * Layered explosive blast with distance attenuation, speed-of-sound delay,
   * and clean slow-mo pitch drop + envelope stretching.
   */
  public playBlast(type: ChargeType, distanceToCamera: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;

    const atten = distAttenuation(distanceToCamera, 0.019, 0.16);
    const delay = speedOfSoundDelay(distanceToCamera, 0.18);
    const start = ctx.currentTime + delay + 0.004;

    const pitchScale = this.slowMo ? 0.46 : 1.0;
    const timeScale = this.slowMo ? 2.4 : 1.0;

    if (type === 'c4') {
      // Sub-bass boom (88Hz -> 28Hz)
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(88 * pitchScale, start);
      sub.frequency.exponentialRampToValueAtTime(Math.max(18, 28 * pitchScale), start + 0.36 * timeScale);
      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.001, start);
      subGain.gain.linearRampToValueAtTime(0.85 * atten, start + 0.008 * timeScale);
      subGain.gain.exponentialRampToValueAtTime(0.001, start + 0.62 * timeScale);
      sub.connect(subGain);
      subGain.connect(bus);
      sub.start(start);
      sub.stop(start + 0.68 * timeScale);

      // Mid-bass chest punch
      const punch = ctx.createOscillator();
      punch.type = 'triangle';
      punch.frequency.setValueAtTime(118 * pitchScale, start);
      punch.frequency.exponentialRampToValueAtTime(Math.max(22, 34 * pitchScale), start + 0.22 * timeScale);
      const punchGain = ctx.createGain();
      punchGain.gain.setValueAtTime(0.45 * atten, start);
      punchGain.gain.exponentialRampToValueAtTime(0.001, start + 0.28 * timeScale);
      punch.connect(punchGain);
      punchGain.connect(bus);
      punch.start(start);
      punch.stop(start + 0.32 * timeScale);

      // Sharp initial detonation crack
      if (this.whiteNoise) {
        const crack = ctx.createBufferSource();
        crack.buffer = this.whiteNoise;
        crack.playbackRate.value = this.slowMo ? 0.45 : 1;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1500 * pitchScale, start);
        bp.frequency.exponentialRampToValueAtTime(Math.max(140, 260 * pitchScale), start + 0.14 * timeScale);
        bp.Q.value = 0.7;
        const crackGain = ctx.createGain();
        crackGain.gain.setValueAtTime(0.68 * atten, start);
        crackGain.gain.exponentialRampToValueAtTime(0.001, start + 0.18 * timeScale);
        crack.connect(bp);
        bp.connect(crackGain);
        crackGain.connect(bus);
        crack.start(start, Math.random() * 0.4, 0.24 * timeScale);
      }

      // Heavy crackly rumble tail (0.9s base)
      const tailBuf = this.crackleNoise ?? this.pinkNoise;
      if (tailBuf) {
        const tail = ctx.createBufferSource();
        tail.buffer = tailBuf;
        tail.playbackRate.value = this.slowMo ? 0.48 : 0.95;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(760 * pitchScale, start);
        bp.frequency.exponentialRampToValueAtTime(Math.max(85, 140 * pitchScale), start + 0.9 * timeScale);
        bp.Q.value = 0.6;
        const tailGain = ctx.createGain();
        tailGain.gain.setValueAtTime(0.001, start);
        tailGain.gain.linearRampToValueAtTime(0.62 * atten, start + 0.025 * timeScale);
        tailGain.gain.exponentialRampToValueAtTime(0.001, start + 0.95 * timeScale);
        tail.connect(bp);
        bp.connect(tailGain);
        tailGain.connect(bus);
        tail.start(start, Math.random() * 0.35, 1.05 * timeScale);
      }
      return;
    }

    if (type === 'shaped') {
      // Sharp high-frequency metallic crack/snap (2800Hz -> 600Hz)
      const snap = ctx.createOscillator();
      snap.type = 'sawtooth';
      snap.frequency.setValueAtTime(2800 * pitchScale, start);
      snap.frequency.exponentialRampToValueAtTime(Math.max(180, 600 * pitchScale), start + 0.08 * timeScale);
      const snapFilter = ctx.createBiquadFilter();
      snapFilter.type = 'bandpass';
      snapFilter.frequency.setValueAtTime(2400 * pitchScale, start);
      snapFilter.Q.value = 1.6;
      const snapGain = ctx.createGain();
      snapGain.gain.setValueAtTime(0.46 * atten, start);
      snapGain.gain.exponentialRampToValueAtTime(0.001, start + 0.1 * timeScale);
      snap.connect(snapFilter);
      snapFilter.connect(snapGain);
      snapGain.connect(bus);
      snap.start(start);
      snap.stop(start + 0.12 * timeScale);

      // Crisp transient noise slice
      if (this.whiteNoise) {
        const src = ctx.createBufferSource();
        src.buffer = this.whiteNoise;
        src.playbackRate.value = this.slowMo ? 0.5 : 1;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.frequency.setValueAtTime(3400 * pitchScale, start);
        hp.frequency.exponentialRampToValueAtTime(Math.max(240, 820 * pitchScale), start + 0.12 * timeScale);
        hp.Q.value = 0.8;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.7 * atten, start);
        g.gain.exponentialRampToValueAtTime(0.001, start + 0.16 * timeScale);
        src.connect(hp);
        hp.connect(g);
        g.connect(bus);
        src.start(start, Math.random() * 0.4, 0.2 * timeScale);
      }

      // Tighter punchy boom
      const boom = ctx.createOscillator();
      boom.type = 'sine';
      boom.frequency.setValueAtTime(108 * pitchScale, start);
      boom.frequency.exponentialRampToValueAtTime(Math.max(22, 42 * pitchScale), start + 0.2 * timeScale);
      const boomGain = ctx.createGain();
      boomGain.gain.setValueAtTime(0.62 * atten, start);
      boomGain.gain.exponentialRampToValueAtTime(0.001, start + 0.36 * timeScale);
      boom.connect(boomGain);
      boomGain.connect(bus);
      boom.start(start);
      boom.stop(start + 0.4 * timeScale);

      // Subtle steel-shearing ring overtone
      const ring = ctx.createOscillator();
      ring.type = 'sine';
      ring.frequency.setValueAtTime(1920 * pitchScale, start + 0.01);
      ring.frequency.exponentialRampToValueAtTime(Math.max(260, 1280 * pitchScale), start + 0.24 * timeScale);
      const ringGain = ctx.createGain();
      ringGain.gain.setValueAtTime(0.11 * atten, start + 0.01);
      ringGain.gain.exponentialRampToValueAtTime(0.001, start + 0.26 * timeScale);
      ring.connect(ringGain);
      ringGain.connect(bus);
      ring.start(start + 0.01);
      ring.stop(start + 0.28 * timeScale);
      return;
    }

    // Directional Kicker: forceful pneumatic/propellant thump + focused whoosh
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(120 * pitchScale, start);
    thump.frequency.exponentialRampToValueAtTime(Math.max(20, 38 * pitchScale), start + 0.28 * timeScale);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.001, start);
    thumpGain.gain.linearRampToValueAtTime(0.8 * atten, start + 0.008 * timeScale);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, start + 0.44 * timeScale);
    thump.connect(thumpGain);
    thumpGain.connect(bus);
    thump.start(start);
    thump.stop(start + 0.48 * timeScale);

    // Secondary propellant chest kick
    const kick = ctx.createOscillator();
    kick.type = 'triangle';
    kick.frequency.setValueAtTime(220 * pitchScale, start);
    kick.frequency.exponentialRampToValueAtTime(Math.max(30, 68 * pitchScale), start + 0.14 * timeScale);
    const kickGain = ctx.createGain();
    kickGain.gain.setValueAtTime(0.38 * atten, start);
    kickGain.gain.exponentialRampToValueAtTime(0.001, start + 0.2 * timeScale);
    kick.connect(kickGain);
    kickGain.connect(bus);
    kick.start(start);
    kick.stop(start + 0.24 * timeScale);

    // Focused directional air whoosh
    if (this.pinkNoise) {
      const whoosh = ctx.createBufferSource();
      whoosh.buffer = this.pinkNoise;
      whoosh.playbackRate.value = this.slowMo ? 0.5 : 1;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(380 * pitchScale, start);
      bp.frequency.exponentialRampToValueAtTime(Math.max(180, 1450 * pitchScale), start + 0.09 * timeScale);
      bp.frequency.exponentialRampToValueAtTime(Math.max(110, 290 * pitchScale), start + 0.52 * timeScale);
      bp.Q.value = 1.4;
      const whooshGain = ctx.createGain();
      whooshGain.gain.setValueAtTime(0.001, start);
      whooshGain.gain.linearRampToValueAtTime(0.56 * atten, start + 0.03 * timeScale);
      whooshGain.gain.exponentialRampToValueAtTime(0.001, start + 0.56 * timeScale);
      whoosh.connect(bp);
      bp.connect(whooshGain);
      whooshGain.connect(bus);
      whoosh.start(start, Math.random() * 0.4, 0.62 * timeScale);
    }
  }

  /**
   * Low-frequency strained concrete/steel groan (55-110Hz), throttled to avoid spam.
   */
  public playStructuralGroan(intensity: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;

    const now = ctx.currentTime;
    if (now - this.lastGroanTime < MIN_GROAN_INTERVAL_S) return;
    this.lastGroanTime = now;

    const level = clamp(intensity, 0.1, 1);
    const pitchScale = this.slowMo ? 0.58 : 1.0;
    const timeScale = this.slowMo ? 1.85 : 1.0;
    const dur = (0.36 + level * 0.34) * timeScale;
    const baseFreq = (55 + Math.random() * 48) * pitchScale;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.linearRampToValueAtTime(baseFreq * 1.18, now + dur * 0.42);
    osc.frequency.linearRampToValueAtTime(baseFreq * 0.84, now + dur);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(baseFreq * 2.1, now);
    bp.frequency.linearRampToValueAtTime(baseFreq * 3.1, now + dur * 0.5);
    bp.frequency.linearRampToValueAtTime(baseFreq * 1.7, now + dur);
    bp.Q.value = 6.5;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22 * level, now + dur * 0.18);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(bp);
    bp.connect(g);
    g.connect(bus);
    osc.start(now);
    osc.stop(now + dur + 0.04);

    if (this.pinkNoise) {
      const friction = ctx.createBufferSource();
      friction.buffer = this.pinkNoise;
      const lp = ctx.createBiquadFilter();
      lp.type = 'bandpass';
      lp.frequency.value = (95 + level * 60) * pitchScale;
      lp.Q.value = 2.8;
      const fg = ctx.createGain();
      fg.gain.setValueAtTime(0.001, now);
      fg.gain.linearRampToValueAtTime(0.18 * level, now + dur * 0.2);
      fg.gain.exponentialRampToValueAtTime(0.001, now + dur);
      friction.connect(lp);
      lp.connect(fg);
      fg.connect(bus);
      friction.start(now, Math.random() * 0.8, dur + 0.04);
    }
  }

  /**
   * Rate-limited (max ~10/sec) material-aware debris impact foley.
   */
  public playDebrisImpact(
    impulse: number,
    material: MaterialType,
    distanceToCamera: number
  ): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;

    const now = ctx.currentTime;
    if (now - this.lastImpactTime < MIN_IMPACT_INTERVAL_S) return;

    // Enforce rolling ~10/sec cap
    while (this.impactTimestamps.length > 0 && now - this.impactTimestamps[0] > 1.0) {
      this.impactTimestamps.shift();
    }
    if (this.impactTimestamps.length >= MAX_IMPACTS_PER_SEC) return;

    this.lastImpactTime = now;
    this.impactTimestamps.push(now);

    const atten = distAttenuation(distanceToCamera, 0.025, 0.12);
    const delay = speedOfSoundDelay(distanceToCamera, 0.12);
    const start = now + delay;
    const pitchScale = this.slowMo ? 0.52 : 1.0;
    const timeScale = this.slowMo ? 1.9 : 1.0;

    if (material === 'glass') {
      const level = clamp(Math.sqrt(Math.max(0, impulse) / 14_000), 0.22, 1.0) * atten;
      const shardCount = 3 + Math.floor(Math.random() * 3);
      for (let i = 0; i < shardCount; i++) {
        const t = start + i * (0.016 + Math.random() * 0.026) * timeScale;
        const osc = ctx.createOscillator();
        osc.type = i % 2 === 0 ? 'sine' : 'triangle';
        const freq = (2600 + Math.random() * 3800) * pitchScale;
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.88, t + 0.08 * timeScale);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.11 * level, t + 0.002);
        g.gain.exponentialRampToValueAtTime(0.001, t + (0.065 + Math.random() * 0.06) * timeScale);
        osc.connect(g);
        g.connect(bus);
        osc.start(t);
        osc.stop(t + 0.14 * timeScale);
      }

      if (this.whiteNoise) {
        const src = ctx.createBufferSource();
        src.buffer = this.whiteNoise;
        src.playbackRate.value = this.slowMo ? 0.55 : 1.0;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 3800 * pitchScale;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.2 * level, start);
        g.gain.exponentialRampToValueAtTime(0.001, start + 0.14 * timeScale);
        src.connect(hp);
        hp.connect(g);
        g.connect(bus);
        src.start(start, Math.random() * 0.5, 0.16 * timeScale);
      }
      return;
    }

    if (material === 'steel' || material === 'craneYellow') {
      const level = clamp(Math.sqrt(Math.max(0, impulse) / 260_000), 0.18, 1.0) * atten;
      const f0 = (260 + Math.random() * 190) * pitchScale;
      const ratios = [1, 1.49, 2.17];
      for (let i = 0; i < ratios.length; i++) {
        const osc = ctx.createOscillator();
        osc.type = i === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(f0 * ratios[i], start);
        const g = ctx.createGain();
        const peak = (0.18 / (i + 1)) * level;
        g.gain.setValueAtTime(peak, start);
        g.gain.exponentialRampToValueAtTime(0.001, start + (0.28 + (2 - i) * 0.08) * timeScale);
        osc.connect(g);
        g.connect(bus);
        osc.start(start);
        osc.stop(start + 0.42 * timeScale);
      }

      if (this.whiteNoise) {
        const src = ctx.createBufferSource();
        src.buffer = this.whiteNoise;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1800 * pitchScale;
        bp.Q.value = 1.6;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.22 * level, start);
        g.gain.exponentialRampToValueAtTime(0.001, start + 0.055 * timeScale);
        src.connect(bp);
        bp.connect(g);
        g.connect(bus);
        src.start(start, Math.random() * 0.4, 0.07 * timeScale);
      }
      return;
    }

    // Concrete / precast concrete / brick rumble thud
    const refImpulse = material === 'brick' ? 80_000 : 190_000;
    const level = clamp(Math.sqrt(Math.max(0, impulse) / refImpulse), 0.16, 1.0) * atten;

    const thud = ctx.createOscillator();
    thud.type = 'sine';
    const fStart = (material === 'brick' ? 115 : 82) + Math.random() * 24;
    thud.frequency.setValueAtTime(fStart * pitchScale, start);
    thud.frequency.exponentialRampToValueAtTime(Math.max(18, 28 * pitchScale), start + 0.16 * timeScale);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.36 * level, start);
    thudGain.gain.exponentialRampToValueAtTime(0.001, start + 0.22 * timeScale);
    thud.connect(thudGain);
    thudGain.connect(bus);
    thud.start(start);
    thud.stop(start + 0.25 * timeScale);

    if (this.pinkNoise) {
      const rubble = ctx.createBufferSource();
      rubble.buffer = this.pinkNoise;
      rubble.playbackRate.value = this.slowMo ? 0.52 : 0.95 + Math.random() * 0.18;
      const filt = ctx.createBiquadFilter();
      filt.type = material === 'brick' ? 'bandpass' : 'lowpass';
      filt.frequency.value = (material === 'brick' ? 760 : 420) * pitchScale;
      filt.Q.value = material === 'brick' ? 0.9 : 0.7;
      const rg = ctx.createGain();
      rg.gain.setValueAtTime(0.3 * level, start);
      rg.gain.exponentialRampToValueAtTime(0.001, start + 0.26 * timeScale);
      rubble.connect(filt);
      filt.connect(rg);
      rg.connect(bus);
      rubble.start(start, Math.random() * 0.6, 0.3 * timeScale);
    }
  }

  /**
   * Urgent dual-tone industrial hazard warning beep (880Hz / 620Hz),
   * rate-limited to at most once every 0.45s.
   */
  public playCollateralAlarm(): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;

    const now = ctx.currentTime;
    if (now - this.lastAlarmTime < MIN_ALARM_INTERVAL_S) return;
    this.lastAlarmTime = now;

    const tones = [880, 620];
    tones.forEach((freq, idx) => {
      const t = now + idx * 0.115;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.008);
      g.gain.setValueAtTime(0.16, t + 0.085);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);

      osc.connect(lp);
      lp.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.115);
    });
  }

  /**
   * Clean industrial chime chord on contract pass, muted low double-buzz on failure.
   */
  public playGradeResult(passed: boolean, stars: number): void {
    const ready = this.ensureReady();
    if (!ready) return;
    const { ctx, bus } = ready;
    const now = ctx.currentTime + 0.02;

    if (passed) {
      const notes =
        stars >= 3
          ? [392.0, 493.88, 587.33, 783.99, 987.77] // G major bright chime
          : stars === 2
            ? [392.0, 493.88, 587.33]
            : [392.0, 587.33];

      notes.forEach((freq, idx) => {
        const t = now + idx * 0.068;
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);

        const shimmer = ctx.createOscillator();
        shimmer.type = 'sine';
        shimmer.frequency.setValueAtTime(freq * 2, t);

        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.18, t + 0.014);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.72);

        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.001, t);
        sg.gain.linearRampToValueAtTime(0.055, t + 0.012);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.45);

        osc.connect(g);
        shimmer.connect(sg);
        g.connect(bus);
        sg.connect(bus);

        osc.start(t);
        shimmer.start(t);
        osc.stop(t + 0.76);
        shimmer.stop(t + 0.5);
      });
      return;
    }

    // Muted low double-buzz on failure
    const buzzFreqs = [165, 138];
    buzzFreqs.forEach((freq, idx) => {
      const t = now + idx * 0.175;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 520;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.22, t + 0.015);
      g.gain.setValueAtTime(0.18, t + 0.12);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.155);

      osc.connect(lp);
      lp.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.165);
    });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.sfxBus = null;
      this.masterFilter = null;
      this.masterGain = null;
    }
  }

  private ensureReady(): { ctx: AudioContext; bus: AudioNode } | null {
    if (this.disposed || this.muted || !this.ctx || !this.sfxBus) return null;
    if (this.ctx.state !== 'running') return null;
    return { ctx: this.ctx, bus: this.sfxBus };
  }

  private buildNoiseBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;

    // White noise (2.0s)
    const whiteLen = Math.floor(sr * 2.0);
    const whiteBuf = ctx.createBuffer(1, whiteLen, sr);
    const wData = whiteBuf.getChannelData(0);
    for (let i = 0; i < whiteLen; i++) {
      wData[i] = Math.random() * 2 - 1;
    }
    this.whiteNoise = whiteBuf;

    // Pink noise via Paul Kellet approximation (2.5s)
    const pinkLen = Math.floor(sr * 2.5);
    const pinkBuf = ctx.createBuffer(1, pinkLen, sr);
    const pData = pinkBuf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < pinkLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    this.pinkNoise = pinkBuf;

    // Crackly debris rumble noise (1.5s)
    const crackleLen = Math.floor(sr * 1.5);
    const crackleBuf = ctx.createBuffer(1, crackleLen, sr);
    const cData = crackleBuf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < crackleLen; i++) {
      const white = Math.random() * 2 - 1;
      lp = lp * 0.72 + white * 0.28;
      const spike = Math.random() < 0.018 ? (Math.random() * 2 - 1) * 0.95 : 0;
      cData[i] = clamp(lp * 1.45 + spike, -1, 1);
    }
    this.crackleNoise = crackleBuf;
  }
}
