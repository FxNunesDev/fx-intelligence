import { describe, expect, it, vi } from 'vitest';
import type { OfficeSnapshot } from '../../shared/types';
import { CompletionSound, completionWave, hasInteractiveWindowsAudio, OfficeCompletionObserver } from './completion-sound';

describe('completion sound', () => {
  it('only reports native audio in an interactive Windows session', () => {
    expect(hasInteractiveWindowsAudio('win32', 'Console')).toBe(true);
    expect(hasInteractiveWindowsAudio('win32', 'RDP-Tcp#4')).toBe(true);
    expect(hasInteractiveWindowsAudio('win32', 'Services')).toBe(false);
    expect(hasInteractiveWindowsAudio('linux', 'Console')).toBe(false);
  });

  it('deduplicates repeated and simultaneous completions without blocking later turns', () => {
    let now = 0;
    const play = vi.fn();
    const sound = new CompletionSound(true, play, () => now);
    sound.complete('worker:1');
    sound.complete('worker:1');
    sound.complete('director:2');
    expect(play).toHaveBeenCalledTimes(1);
    now = 12_000;
    sound.complete('worker:1');
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('never lets playback errors interrupt work', () => {
    const sound = new CompletionSound(true, () => { throw new Error('audio'); });
    expect(() => sound.complete('task:1')).not.toThrow();
    const play = vi.fn();
    new CompletionSound(false, play).complete('task:2');
    expect(play).not.toHaveBeenCalled();
  });

  it('generates a valid short PCM wave', () => {
    const wave = completionWave();
    expect(wave.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wave.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wave.readUInt32LE(4)).toBe(wave.length - 8);
    expect(wave.readUInt16LE(20)).toBe(1);
    expect(wave.readUInt32LE(40)).toBe(wave.length - 44);
  });

  it('ignores historical, failed and demo activity and announces new turns once', () => {
    const complete = vi.fn();
    const observer = new OfficeCompletionObserver(complete);
    const snapshot = (id: string, error = false, demo = false) => ({
      meta: { demo },
      agents: [{ id: 'agent', recent: [{ id, kind: 'done', error }] }],
    }) as unknown as OfficeSnapshot;
    observer.ingest(snapshot('old'));
    observer.ingest(snapshot('failed', true));
    observer.ingest(snapshot('demo', false, true));
    expect(complete).not.toHaveBeenCalled();
    observer.ingest(snapshot('new'));
    observer.ingest(snapshot('new'));
    expect(complete).toHaveBeenCalledExactlyOnceWith('office:agent:new');
  });
});
