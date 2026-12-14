import { HardwareCommand } from '../types';

/**
 * Optional USB Web Serial Bridge (Chrome/Edge Desktop/Android OTG)
 * Sends compact serial lines `M:<left>,<right>,<laser>,<pan>,<tilt>\n` at 115200 baud
 * so Arduino / ESP32 robot hardware plugged via USB cable moves & logs in real time.
 */
class WebSerialHardwareBridge {
  private port: any = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private encoder = new TextEncoder();
  private isConnected = false;
  private logListeners = new Set<(line: string) => void>();
  private lastEyeSent = '';
  private lastEyeSentAt = 0;
  private lastCmdSent = '';
  private lastCmdSentAt = 0;
  private lastSpeedSent = 0;
  private lastSpeedSentAt = 0;
  private lastRaghavSentAt = 0;

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  public getIsConnected(): boolean {
    return this.isConnected;
  }

  public onLog(cb: (line: string) => void): () => void {
    this.logListeners.add(cb);
    return () => {
      this.logListeners.delete(cb);
    };
  }

  private emitLog(line: string) {
    this.logListeners.forEach((cb) => {
      try {
        cb(line);
      } catch {
        // Ignore listener errors
      }
    });
  }

  private startReadLoop(port: any) {
    if (!port?.readable) return;
    const decoder = new TextDecoder();
    let buffer = '';
    const reader = port.readable.getReader();
    this.reader = reader;

    (async () => {
      try {
        while (this.isConnected) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const l of lines) {
              const trimmed = l.trim();
              if (trimmed) this.emitLog(trimmed);
            }
          }
        }
      } catch {
        // Ignore stream closure
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore
        }
        this.reader = null;
      }
    })();
  }

  public async connect(): Promise<boolean> {
    if (!this.isSupported()) return false;
    try {
      const serial = (navigator as any).serial;
      const port = await serial.requestPort();
      await port.open({ baudRate: 115200 });
      this.port = port;
      this.writer = port.writable?.getWriter() || null;
      this.isConnected = Boolean(this.writer);
      if (this.isConnected) {
        this.startReadLoop(port);
        await this.sendRawLine('STATUS');
      }
      return this.isConnected;
    } catch {
      this.isConnected = false;
      return false;
    }
  }

  public async sendRawLine(line: string): Promise<boolean> {
    if (!this.isConnected || !this.writer) return false;
    try {
      const normalized = line.endsWith('\n') ? line : `${line}\n`;
      await this.writer.write(this.encoder.encode(normalized));
      return true;
    } catch {
      await this.disconnect();
      return false;
    }
  }

  public async sendCommand(
    cmd: Pick<HardwareCommand, 'leftMotor' | 'rightMotor' | 'laser' | 'pan' | 'tilt'> & {
      raghavMode?: boolean;
      raghavPhaseMs?: number;
      speedScale?: number;
    }
  ) {
    if (!this.isConnected || !this.writer) return;
    if (typeof cmd.speedScale === 'number') {
      const pct = Math.max(15, Math.min(100, Math.round(cmd.speedScale * 100)));
      if (pct !== this.lastSpeedSent || Date.now() - this.lastSpeedSentAt > 2000) {
        await this.setSpeedPct(pct);
      }
    }

    if (cmd.raghavMode) {
      const now = Date.now();
      if (now - this.lastRaghavSentAt < 650) return;
      this.lastRaghavSentAt = now;
      await this.sendRawLine(`RAGHAV:${Math.max(0, Math.round(cmd.raghavPhaseMs || 0))}`);
      return;
    }

    const line = `M:${Math.round(cmd.leftMotor)},${Math.round(cmd.rightMotor)},${cmd.laser ? 1 : 0},${Math.round(
      cmd.pan
    )},${Math.round(cmd.tilt)}`;
    const now = Date.now();
    if (line === this.lastCmdSent && now - this.lastCmdSentAt < 65) return;
    this.lastCmdSent = line;
    this.lastCmdSentAt = now;
    await this.sendRawLine(line);
  }

  public async setSpeedPct(pct: number) {
    const safe = Math.max(15, Math.min(100, Math.round(pct)));
    const now = Date.now();
    if (safe === this.lastSpeedSent && now - this.lastSpeedSentAt < 120) return;
    this.lastSpeedSent = safe;
    this.lastSpeedSentAt = now;
    await this.sendRawLine(`SPEED:${safe}`);
  }

  public async setLaser(on: boolean) {
    await this.sendRawLine(on ? 'LASER:1' : 'LASER:0');
  }

  public async sendEye(anim: string, lookX = 0, lookY = 0) {
    if (!this.isConnected || !this.writer) return;
    const lx = Math.max(-100, Math.min(100, Math.round(lookX)));
    const ly = Math.max(-100, Math.min(100, Math.round(lookY)));
    const line = `EYE:${anim},${lx},${ly}`;
    const now = Date.now();
    if (line === this.lastEyeSent && now - this.lastEyeSentAt < 600) return;
    this.lastEyeSent = line;
    this.lastEyeSentAt = now;
    await this.sendRawLine(line);
  }

  public async disconnect() {
    this.isConnected = false;
    try {
      await this.reader?.cancel();
      this.reader?.releaseLock();
    } catch {
      // Ignore
    }
    this.reader = null;
    try {
      this.writer?.releaseLock();
    } catch {
      // Ignore
    }
    this.writer = null;
    try {
      await this.port?.close();
    } catch {
      // Ignore
    }
    this.port = null;
  }
}

export const webSerialHardware = new WebSerialHardwareBridge();
