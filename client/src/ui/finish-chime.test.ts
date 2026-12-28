import { describe, expect, it, vi } from 'vitest';
import { FinishChime } from './finish-chime';

class FakeOscillator {
  type = 'sine';
  frequency = { value: 0 };
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeGain {
  gain = {
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
  connect = vi.fn();
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = 'running';
  currentTime = 1;
  destination = {};
  oscillators: FakeOscillator[] = [];
  resume = vi.fn(async () => undefined);
  createOscillator = vi.fn(() => {
    const osc = new FakeOscillator();
    this.oscillators.push(osc);
    return osc;
  });
  createGain = vi.fn(() => new FakeGain());
  constructor() {
    FakeAudioContext.instances.push(this);
  }
}

describe('FinishChime', () => {
  it('toca três notas quando o áudio já está liberado', () => {
    FakeAudioContext.instances = [];
    vi.stubGlobal('addEventListener', vi.fn());
    vi.stubGlobal('window', { AudioContext: FakeAudioContext });
    const chime = new FinishChime();
    chime.play();
    const ac = FakeAudioContext.instances[0];
    expect(ac.oscillators.length).toBe(3);
    expect(ac.oscillators.map((o) => o.frequency.value)).toEqual([659.25, 880, 1046.5]);
    vi.unstubAllGlobals();
  });
});
