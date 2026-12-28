// Alerta sonoro de conclusão (estilo ChatGPT): toca quando uma conversa termina.
// Independente do opt-in de sons do ambiente — o navegador só libera o áudio depois
// do primeiro gesto do usuário (clique/tecla/touch), então o contexto é destravado ali.

export class FinishChime {
  private ac: AudioContext | null = null;

  constructor() {
    const unlock = (): void => this.unlock();
    addEventListener('pointerdown', unlock, { passive: true });
    addEventListener('keydown', unlock);
    addEventListener('touchstart', unlock, { passive: true });
  }

  private context(): AudioContext | null {
    if (this.ac) return this.ac;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.ac = new Ctor();
    } catch {
      this.ac = null;
    }
    return this.ac;
  }

  private unlock(): void {
    const ac = this.context();
    if (!ac) return;
    if (ac.state === 'suspended') void ac.resume().catch(() => undefined);
  }

  /** Toca um sino curto de três notas (E5 → A5 → C6), suave como o aviso do ChatGPT. */
  play(): void {
    const ac = this.context();
    if (!ac) return;
    const start = (): void => {
      if (ac.state !== 'running') return;
      const base = ac.currentTime + 0.02;
      const notes: Array<[number, number]> = [[659.25, 0], [880, 0.14], [1046.5, 0.28]];
      for (const [freq, offset] of notes) {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, base + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, base + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, base + offset + 0.55);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(base + offset);
        osc.stop(base + offset + 0.6);
      }
    };
    if (ac.state === 'running') start();
    else void ac.resume().then(start).catch(() => undefined);
  }
}
