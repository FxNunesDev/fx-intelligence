import { spawn, spawnSync } from 'node:child_process';
import type { OfficeSnapshot } from '../../shared/types';

export type CompletionSink = (key: string) => void;

/** Windows sounds run in the panel's interactive session, independently of the browser. */
export function hasInteractiveWindowsAudio(
  platform: NodeJS.Platform = process.platform,
  session: string | undefined = process.env.SESSIONNAME,
): boolean {
  return platform === 'win32' && !!session && /^(console|rdp-|ica-)/i.test(session);
}

/** Scheduled interactive tasks may have no SESSIONNAME environment variable. */
export function detectWindowsAudio(): boolean {
  if (process.platform !== 'win32') return false;
  if (process.env.SESSIONNAME) return hasInteractiveWindowsAudio('win32', process.env.SESSIONNAME);
  try {
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      '[Diagnostics.Process]::GetCurrentProcess().SessionId',
    ], { windowsHide: true, encoding: 'utf8', timeout: 5000, shell: false });
    return result.status === 0 && Number(result.stdout?.trim()) > 0;
  } catch { return false; }
}

/** A short three-note PCM chime, generated locally without external audio files. */
export function completionWave(): Buffer {
  const rate = 16000;
  const notes = [659.25, 880, 1046.5];
  const spacing = 0.14;
  const duration = 0.24;
  const samples = Math.ceil((spacing * (notes.length - 1) + duration) * rate);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const time = i / rate;
    let value = 0;
    notes.forEach((frequency, index) => {
      const t = time - index * spacing;
      if (t < 0 || t >= duration) return;
      const envelope = Math.min(1, t / 0.015) * Math.exp(-4 * t / duration)
        * Math.min(1, (duration - t) / 0.025);
      value += Math.sin(2 * Math.PI * frequency * t) * envelope;
    });
    wav.writeInt16LE(Math.round(value * 9000), 44 + i * 2);
  }
  return wav;
}

const waveBase64 = completionWave().toString('base64');

export function playWindowsCompletionSound(): void {
  // The command contains only a locally generated WAV. No user text is interpolated.
  const command = `$m = [IO.MemoryStream]::new([Convert]::FromBase64String('${waveBase64}')); $p = [System.Media.SoundPlayer]::new($m); $p.PlaySync(); $p.Dispose(); $m.Dispose()`;
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command,
    ], { windowsHide: true, stdio: 'ignore', shell: false });
    child.on('error', () => undefined);
    child.unref();
  } catch { /* Audio must never interrupt work. */ }
}

/** Deduplicates repeated notifications and combines simultaneous completions. */
export class CompletionSound {
  private readonly seen = new Map<string, number>();
  private lastPlayed = -Infinity;
  constructor(
    readonly available = detectWindowsAudio(),
    private readonly play: () => void = playWindowsCompletionSound,
    private readonly now: () => number = Date.now,
  ) {}

  complete: CompletionSink = (key) => {
    if (!this.available || !key) return;
    const at = this.now();
    const previous = this.seen.get(key);
    if (previous !== undefined && at - previous < 10_000) return;
    this.seen.set(key, at);
    if (this.seen.size > 2_000) {
      for (const [id, time] of this.seen) if (at - time >= 10_000) this.seen.delete(id);
      if (this.seen.size > 2_000) this.seen.delete(this.seen.keys().next().value!);
    }
    if (at - this.lastPlayed < 2_000) return;
    this.lastPlayed = at;
    try { this.play(); } catch { /* Audio is best effort. */ }
  };
}

/** Observe local agent turns without replaying old activity on startup. */
export class OfficeCompletionObserver {
  private readonly lastDone = new Map<string, string>();
  private readonly known = new Set<string>();
  private readonly startedAt = Date.now();
  private initialized = false;
  constructor(private readonly complete: CompletionSink) {}

  ingest(snapshot: OfficeSnapshot): void {
    if (snapshot.meta.demo) return;
    const live = new Set<string>();
    for (const agent of snapshot.agents) {
      live.add(agent.id);
      const done = [...agent.recent].reverse().find(activity => activity.kind === 'done' && !activity.error);
      if (done && this.initialized && (this.known.has(agent.id) || done.at >= this.startedAt)
          && this.lastDone.get(agent.id) !== done.id) {
        this.complete('office:' + agent.id + ':' + done.id);
      }
      if (done) this.lastDone.set(agent.id, done.id);
      this.known.add(agent.id);
    }
    for (const id of this.known) if (!live.has(id)) {
      this.known.delete(id);
      this.lastDone.delete(id);
    }
    this.initialized = true;
  }
}
