import type { WebSocket } from 'ws';

export type HardwareDirection = 'STOP' | 'FORWARD' | 'BACKWARD' | 'LEFT' | 'RIGHT';
export type OledEyeAnim =
  | 'idle'
  | 'study'
  | 'alert'
  | 'wall'
  | 'dance'
  | 'win'
  | 'sad'
  | 'wink'
  | 'meditate'
  | 'rps'
  | 'rps_rock'
  | 'rps_paper'
  | 'rps_scissors'
  | 'tictactoe'
  | 'control'
  | 'confused';

export type VoiceSection =
  | 'dashboard'
  | 'study'
  | 'fun'
  | 'meditation'
  | 'vision'
  | 'chill'
  | 'assistant'
  | 'normal';

export interface ServerChestState {
  activeMode: 'dashboard' | 'normal' | 'study' | 'meditation' | 'fun' | 'vision' | 'chill';
  funSubMode: 'menu' | 'dance' | 'tictactoe' | 'rps' | 'piano';
  gameSubMode: 'menu' | 'object_detection' | 'control_me';
  meditationEnv: 'mountain' | 'forest' | 'beach';
  meditationActive: boolean;
  danceTrack: 'bezubaan_slowed' | 'uploaded_video';
  dancePlaying: boolean;
  globalMuted: boolean;
  sectionMutes: Record<VoiceSection, boolean>;
  studyAlarmEnabled: boolean;
  updatedAt: number;
}

export interface ServerHardwareCommand {
  dir: HardwareDirection;
  leftMotor: number;
  rightMotor: number;
  laser: boolean;
  pan: number;
  tilt: number;
  eyeAnim: OledEyeAnim;
  lookX: number; // -100..100 integer scaled for ESP32 OLED
  lookY: number; // -100..100 integer scaled for ESP32 OLED
  source: 'autonomous' | 'controller' | 'dance' | 'game' | 'idle';
  speedScale: number;
  raghavMode: boolean;
  raghavPhaseMs: number;
  timestamp: number;
}

// Constant 20% speed reduction from original 100% (0.80 => 204 PWM) with zero ramping latency
const CONSTANT_SPEED_SCALE = 0.8;
const MIN_SPEED_SCALE = 0.15;
const MAX_SPEED_SCALE = 1.0;

class HardwareBridge {
  private command: ServerHardwareCommand = {
    dir: 'STOP',
    leftMotor: 0,
    rightMotor: 0,
    laser: false,
    pan: 90,
    tilt: 90,
    eyeAnim: 'idle',
    lookX: 0,
    lookY: 0,
    source: 'idle',
    speedScale: CONSTANT_SPEED_SCALE,
    raghavMode: false,
    raghavPhaseMs: 0,
    timestamp: Date.now(),
  };

  private chestState: ServerChestState = {
    activeMode: 'dashboard',
    funSubMode: 'menu',
    gameSubMode: 'menu',
    meditationEnv: 'forest',
    meditationActive: false,
    danceTrack: 'bezubaan_slowed',
    dancePlaying: false,
    globalMuted: false,
    sectionMutes: {
      dashboard: false,
      study: false,
      fun: false,
      meditation: false,
      vision: false,
      chill: false,
      assistant: false,
      normal: false,
    },
    studyAlarmEnabled: true,
    updatedAt: Date.now(),
  };

  private hardwareClients = new Set<WebSocket>();
  private esp32WebhookUrl = '';
  private esp32CamUrl = '';
  private lastWebhookSentAt = 0;
  private lastHttpPollAt = 0;
  private esp32HttpIp = '';
  private esp32HttpRssi = 0;

  private rawLeftMotor = 0;
  private rawRightMotor = 0;
  private onGovernorTickCb: (() => void) | null = null;

  public setOnGovernorTick(cb: () => void) {
    this.onGovernorTickCb = cb;
  }

  private clampSpeedScale(scale?: number): number {
    if (typeof scale !== 'number' || !Number.isFinite(scale)) {
      return this.command.speedScale || CONSTANT_SPEED_SCALE;
    }
    return Math.max(MIN_SPEED_SCALE, Math.min(MAX_SPEED_SCALE, Number(scale.toFixed(2))));
  }

  private computeConstantMotors(
    requestedDir: HardwareDirection,
    rawLeft: number,
    rawRight: number,
    speedScale: number,
    raghavMode: boolean
  ): {
    left: number;
    right: number;
    dir: HardwareDirection;
  } {
    if (raghavMode || requestedDir === 'STOP') {
      return { left: 0, right: 0, dir: 'STOP' };
    }

    const rawMag = Math.max(Math.abs(rawLeft), Math.abs(rawRight));
    if (rawMag <= 5) {
      return { left: 0, right: 0, dir: 'STOP' };
    }

    // Uniform constant speed across every mode & direction (default 0.80 => 204 PWM, 20% below 255 max)
    const constantPwm = Math.max(38, Math.min(255, Math.round(255 * speedScale)));
    const left = Math.abs(rawLeft) > 5 ? Math.sign(rawLeft) * constantPwm : 0;
    const right = Math.abs(rawRight) > 5 ? Math.sign(rawRight) * constantPwm : 0;

    return {
      left,
      right,
      dir: requestedDir,
    };
  }

  private emitHardwarePacket(urgent: boolean) {
    const payload = JSON.stringify({
      type: 'hw_cmd',
      dir: this.command.dir,
      left: this.command.leftMotor,
      right: this.command.rightMotor,
      laser: this.command.laser,
      pan: this.command.pan,
      tilt: this.command.tilt,
      eye: this.command.eyeAnim,
      lookX: this.command.lookX,
      lookY: this.command.lookY,
      source: this.command.source,
      speedScale: this.command.speedScale,
      raghavMode: this.command.raghavMode,
      raghavPhaseMs: this.command.raghavPhaseMs,
    });

    this.hardwareClients.forEach((client) => {
      if (client.readyState === 1) {
        client.send(payload);
      }
    });

    if (this.esp32WebhookUrl) {
      const now = Date.now();
      if (urgent || now - this.lastWebhookSentAt > 65) {
        this.lastWebhookSentAt = now;
        const sep = this.esp32WebhookUrl.includes('?') ? '&' : '?';
        const url = `${this.esp32WebhookUrl}${sep}dir=${this.command.dir}&left=${this.command.leftMotor}&right=${this.command.rightMotor}&laser=${this.command.laser ? 1 : 0}&pan=${this.command.pan}&tilt=${this.command.tilt}&raghav=${this.command.raghavMode ? 1 : 0}`;
        fetch(url, { signal: AbortSignal.timeout(800) }).catch(() => {});
      }
    }
  }

  public getChestState(): ServerChestState {
    return this.chestState;
  }

  public updateChestState(partial: Partial<ServerChestState>): ServerChestState {
    const prev = this.chestState;
    this.chestState = {
      ...this.chestState,
      ...partial,
      sectionMutes: {
        ...this.chestState.sectionMutes,
        ...(partial.sectionMutes || {}),
      },
      updatedAt: Date.now(),
    };

    const modeChanged =
      partial.activeMode !== undefined ||
      partial.funSubMode !== undefined ||
      partial.gameSubMode !== undefined ||
      partial.dancePlaying !== undefined ||
      partial.danceTrack !== undefined ||
      partial.meditationActive !== undefined;

    if (modeChanged) {
      const m = this.chestState;
      let nextEye: OledEyeAnim = 'idle';
      if (m.activeMode === 'meditation') {
        nextEye = 'meditate';
      } else if (m.activeMode === 'study') {
        nextEye = 'study';
      } else if (m.activeMode === 'chill') {
        nextEye = 'idle';
      } else if (m.activeMode === 'fun') {
        if (m.funSubMode === 'dance') nextEye = 'dance';
        else if (m.funSubMode === 'tictactoe') nextEye = 'tictactoe';
        else if (m.funSubMode === 'rps') nextEye = 'rps';
        else if (m.funSubMode === 'piano') nextEye = 'dance';
        else nextEye = 'idle';
      } else if (m.activeMode === 'vision') {
        if (m.gameSubMode === 'object_detection') nextEye = 'study';
        else if (m.gameSubMode === 'control_me') nextEye = 'control';
        else nextEye = 'idle';
      } else {
        nextEye = 'idle';
      }

      const leavingDance =
        prev.activeMode === 'fun' &&
        prev.funSubMode === 'dance' &&
        !(m.activeMode === 'fun' && m.funSubMode === 'dance');
      if (
        leavingDance ||
        (m.activeMode === 'fun' && m.funSubMode === 'dance' && !m.dancePlaying && prev.dancePlaying)
      ) {
        this.updateCommand({
          dir: 'STOP',
          leftMotor: 0,
          rightMotor: 0,
          laser: false,
          raghavMode: false,
          raghavPhaseMs: 0,
          eyeAnim: nextEye,
          lookX: 0,
          lookY: 0,
          source: 'idle',
        });
      } else {
        this.setEyeState(nextEye, 0, 0);
      }
    }

    return this.chestState;
  }

  public registerHardwareClient(ws: WebSocket) {
    this.hardwareClients.add(ws);
    if (ws.readyState === 1) {
      ws.send(
        JSON.stringify({
          type: 'hw_cmd',
          dir: this.command.dir,
          left: this.command.leftMotor,
          right: this.command.rightMotor,
          laser: this.command.laser,
          pan: this.command.pan,
          tilt: this.command.tilt,
          eye: this.command.eyeAnim,
          lookX: this.command.lookX,
          lookY: this.command.lookY,
          source: this.command.source,
          speedScale: this.command.speedScale,
          raghavMode: this.command.raghavMode,
          raghavPhaseMs: this.command.raghavPhaseMs,
        })
      );
    }
  }

  public removeHardwareClient(ws: WebSocket) {
    this.hardwareClients.delete(ws);
  }

  public markHttpPoll(ip?: string, rssi?: number): { transitionedOnline: boolean } {
    const wasOnline = this.isHttpOnline();
    this.lastHttpPollAt = Date.now();
    if (ip && ip.trim()) {
      this.esp32HttpIp = ip.trim();
    }
    if (typeof rssi === 'number' && Number.isFinite(rssi) && rssi !== 0) {
      this.esp32HttpRssi = rssi;
    }
    return { transitionedOnline: !wasOnline };
  }

  public isHttpOnline(): boolean {
    return this.lastHttpPollAt > 0 && Date.now() - this.lastHttpPollAt < 4500;
  }

  private isSafeHardwareUrl(raw: string): { valid: boolean; normalized: string } {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { valid: true, normalized: '' };
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { valid: false, normalized: '' };
      }
      if (parsed.username || parsed.password) {
        return { valid: false, normalized: '' };
      }
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (
        !host ||
        host === 'localhost' ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host === 'metadata' ||
        host === 'metadata.google.internal' ||
        host.startsWith('127.') ||
        host.startsWith('169.254.') ||
        host.startsWith('fe80:') ||
        host.endsWith('.internal')
      ) {
        return { valid: false, normalized: '' };
      }
      return { valid: true, normalized: parsed.toString() };
    } catch {
      return { valid: false, normalized: '' };
    }
  }

  public setEsp32WebhookUrl(url: string): boolean {
    const check = this.isSafeHardwareUrl(url);
    if (!check.valid) return false;
    this.esp32WebhookUrl = check.normalized;
    return true;
  }

  public setEsp32CamUrl(url: string): boolean {
    const check = this.isSafeHardwareUrl(url);
    if (!check.valid) return false;
    this.esp32CamUrl = check.normalized;
    return true;
  }

  public getEsp32CamUrl(): string {
    return this.esp32CamUrl;
  }

  public getStatus() {
    const httpOnline = this.isHttpOnline();
    return {
      connectedHardwareClients: this.hardwareClients.size + (httpOnline ? 1 : 0),
      esp32HttpOnline: httpOnline,
      lastHttpPollAt: this.lastHttpPollAt,
      esp32HttpIp: this.esp32HttpIp,
      esp32HttpRssi: this.esp32HttpRssi,
      esp32WebhookUrl: this.esp32WebhookUrl,
      esp32CamUrl: this.esp32CamUrl,
      command: this.command,
    };
  }

  public getCommand(): ServerHardwareCommand {
    return this.command;
  }

  public setEyeState(eyeAnim: OledEyeAnim, lookX = 0, lookY = 0): ServerHardwareCommand {
    return this.updateCommand({ eyeAnim, lookX, lookY });
  }

  public updateCommand(partial: Partial<ServerHardwareCommand>): ServerHardwareCommand {
    const now = Date.now();
    const hasMotorUpdate =
      partial.leftMotor !== undefined ||
      partial.rightMotor !== undefined ||
      partial.dir !== undefined ||
      partial.raghavMode !== undefined ||
      (partial.speedScale !== undefined && (Math.abs(this.rawLeftMotor) > 5 || Math.abs(this.rawRightMotor) > 5));

    const rawLookX = partial.lookX ?? this.command.lookX;
    const rawLookY = partial.lookY ?? this.command.lookY;
    const scaledX = Math.abs(rawLookX) <= 1 ? Math.round(rawLookX * 100) : Math.round(rawLookX);
    const scaledY = Math.abs(rawLookY) <= 1 ? Math.round(rawLookY * 100) : Math.round(rawLookY);

    const nextRaghavMode =
      partial.raghavMode !== undefined
        ? Boolean(partial.raghavMode)
        : partial.source && partial.source !== 'dance'
          ? false
          : this.command.raghavMode;
    const nextRaghavPhaseMs =
      partial.raghavPhaseMs !== undefined
        ? Math.max(0, Math.round(partial.raghavPhaseMs))
        : nextRaghavMode
          ? this.command.raghavPhaseMs
          : 0;

    const nextSpeedScale = this.clampSpeedScale(partial.speedScale);

    if (hasMotorUpdate) {
      const requestedDir = partial.dir ?? this.command.dir;
      const requestedLeft =
        requestedDir === 'STOP'
          ? 0
          : Math.max(-255, Math.min(255, Math.round(partial.leftMotor ?? this.rawLeftMotor)));
      const requestedRight =
        requestedDir === 'STOP'
          ? 0
          : Math.max(-255, Math.min(255, Math.round(partial.rightMotor ?? this.rawRightMotor)));

      this.rawLeftMotor = requestedDir === 'STOP' ? 0 : requestedLeft;
      this.rawRightMotor = requestedDir === 'STOP' ? 0 : requestedRight;

      const constantOut = this.computeConstantMotors(
        requestedDir,
        this.rawLeftMotor,
        this.rawRightMotor,
        nextSpeedScale,
        nextRaghavMode
      );

      this.command = {
        ...this.command,
        ...partial,
        dir: constantOut.dir,
        leftMotor: constantOut.left,
        rightMotor: constantOut.right,
        speedScale: nextSpeedScale,
        pan: Math.max(0, Math.min(180, Math.round(partial.pan ?? this.command.pan))),
        tilt: Math.max(0, Math.min(180, Math.round(partial.tilt ?? this.command.tilt))),
        eyeAnim: partial.eyeAnim ?? this.command.eyeAnim,
        lookX: Math.max(-100, Math.min(100, scaledX)),
        lookY: Math.max(-100, Math.min(100, scaledY)),
        raghavMode: nextRaghavMode,
        raghavPhaseMs: nextRaghavPhaseMs,
        timestamp: now,
      };
    } else {
      this.command = {
        ...this.command,
        ...partial,
        speedScale: nextSpeedScale,
        pan: Math.max(0, Math.min(180, Math.round(partial.pan ?? this.command.pan))),
        tilt: Math.max(0, Math.min(180, Math.round(partial.tilt ?? this.command.tilt))),
        eyeAnim: partial.eyeAnim ?? this.command.eyeAnim,
        lookX: Math.max(-100, Math.min(100, scaledX)),
        lookY: Math.max(-100, Math.min(100, scaledY)),
        raghavMode: nextRaghavMode,
        raghavPhaseMs: nextRaghavPhaseMs,
        timestamp: now,
      };
    }

    const urgent = this.command.dir === 'STOP' || partial.laser !== undefined || hasMotorUpdate;
    this.emitHardwarePacket(urgent);
    this.onGovernorTickCb?.();

    return this.command;
  }

  public stopAll(): ServerHardwareCommand {
    return this.updateCommand({
      dir: 'STOP',
      leftMotor: 0,
      rightMotor: 0,
      laser: false,
      pan: 90,
      tilt: 90,
      raghavMode: false,
      raghavPhaseMs: 0,
      source: 'idle',
    });
  }
}

export const hardwareBridge = new HardwareBridge();
