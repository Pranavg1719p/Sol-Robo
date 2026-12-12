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
  | 'assistant'
  | 'normal';

export interface ServerChestState {
  activeMode: 'dashboard' | 'normal' | 'study' | 'meditation' | 'fun' | 'vision';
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

const DEFAULT_START_STOP_SCALE = 0.2;
const DEFAULT_MAX_CRUISE_SCALE = 0.3;
const MIN_SPEED_SCALE = 0.15;
const MAX_SPEED_SCALE = 1.0;
const SOFT_START_RAMP_MS = 300;
const SUSTAIN_DELAY_MS = 3000;
const SUSTAIN_RAMP_MS = 1200;
const SOFT_STOP_RAMP_MS = 260;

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
    speedScale: DEFAULT_MAX_CRUISE_SCALE,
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

  // Balance Motion Governor State (enforces 80% reduction / 20% at start & stop, rising gently to 20%-30% after 3s)
  private rawLeftMotor = 0;
  private rawRightMotor = 0;
  private movingStartedAt = 0;
  private isStopping = false;
  private stopStartedAt = 0;
  private stopStartLeft = 0;
  private stopStartRight = 0;
  private onGovernorTickCb: (() => void) | null = null;
  private governorInterval: ReturnType<typeof setInterval> | null = null;

  public setOnGovernorTick(cb: () => void) {
    this.onGovernorTickCb = cb;
  }

  private clampCruiseCeiling(scale?: number): number {
    if (typeof scale !== 'number' || !Number.isFinite(scale)) {
      return this.command.speedScale || DEFAULT_MAX_CRUISE_SCALE;
    }
    return Math.max(MIN_SPEED_SCALE, Math.min(MAX_SPEED_SCALE, Number(scale.toFixed(2))));
  }

  private getStartStopScaleForCeiling(cruiseCeiling: number): number {
    if (cruiseCeiling <= 0.31) {
      return Math.min(DEFAULT_START_STOP_SCALE, cruiseCeiling);
    }
    return Math.max(MIN_SPEED_SCALE, Number((cruiseCeiling * 0.65).toFixed(3)));
  }

  private computeGovernedMotors(now: number): {
    left: number;
    right: number;
    dir: HardwareDirection;
    stillRamping: boolean;
  } {
    if (this.command.raghavMode) {
      return { left: 0, right: 0, dir: 'STOP', stillRamping: false };
    }

    const rawMag = Math.max(Math.abs(this.rawLeftMotor), Math.abs(this.rawRightMotor));

    if (rawMag <= 5) {
      if (!this.isStopping) {
        return { left: 0, right: 0, dir: 'STOP', stillRamping: false };
      }
      const elapsedStop = Math.max(0, now - this.stopStartedAt);
      if (elapsedStop >= SOFT_STOP_RAMP_MS) {
        this.isStopping = false;
        this.stopStartLeft = 0;
        this.stopStartRight = 0;
        return { left: 0, right: 0, dir: 'STOP', stillRamping: false };
      }
      const frac = 1 - elapsedStop / SOFT_STOP_RAMP_MS;
      const decelL = Math.round(this.stopStartLeft * frac);
      const decelR = Math.round(this.stopStartRight * frac);
      if (Math.abs(decelL) <= 2 && Math.abs(decelR) <= 2) {
        this.isStopping = false;
        return { left: 0, right: 0, dir: 'STOP', stillRamping: false };
      }
      return {
        left: decelL,
        right: decelR,
        dir: this.command.dir === 'STOP' ? 'FORWARD' : this.command.dir,
        stillRamping: true,
      };
    }

    const elapsedMove = this.movingStartedAt > 0 ? Math.max(0, now - this.movingStartedAt) : 0;
    const cruiseCeiling = this.clampCruiseCeiling(this.command.speedScale);
    const startStopScale = this.getStartStopScaleForCeiling(cruiseCeiling);

    let scale = startStopScale;
    let stillRamping = true;

    if (elapsedMove < SOFT_START_RAMP_MS) {
      const startFrac = elapsedMove / SOFT_START_RAMP_MS;
      scale = startStopScale * (0.45 + 0.55 * startFrac);
    } else if (elapsedMove < SUSTAIN_DELAY_MS) {
      scale = startStopScale;
      stillRamping = cruiseCeiling > startStopScale + 0.005;
    } else {
      const sustainElapsed = elapsedMove - SUSTAIN_DELAY_MS;
      const sustainFrac = Math.min(1, sustainElapsed / SUSTAIN_RAMP_MS);
      scale = startStopScale + (cruiseCeiling - startStopScale) * sustainFrac;
      stillRamping = sustainFrac < 1;
    }

    const governedLeft = Math.max(-255, Math.min(255, Math.round(this.rawLeftMotor * scale)));
    const governedRight = Math.max(-255, Math.min(255, Math.round(this.rawRightMotor * scale)));

    return {
      left: governedLeft,
      right: governedRight,
      dir: this.command.dir,
      stillRamping,
    };
  }

  private ensureGovernorLoop() {
    if (this.governorInterval) return;
    this.governorInterval = setInterval(() => {
      const now = Date.now();
      const { left, right, dir, stillRamping } = this.computeGovernedMotors(now);
      const changed =
        left !== this.command.leftMotor ||
        right !== this.command.rightMotor ||
        (left === 0 && right === 0 && this.command.dir !== 'STOP');

      if (changed) {
        this.command = {
          ...this.command,
          dir: left === 0 && right === 0 ? 'STOP' : dir,
          leftMotor: left,
          rightMotor: right,
          timestamp: now,
        };
        this.emitHardwarePacket(false);
        this.onGovernorTickCb?.();
      }

      if (!stillRamping) {
        this.stopGovernorLoop();
      }
    }, 55);
  }

  private stopGovernorLoop() {
    if (this.governorInterval) {
      clearInterval(this.governorInterval);
      this.governorInterval = null;
    }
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
      if (urgent || now - this.lastWebhookSentAt > 85) {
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

    const clampedCeiling = this.clampCruiseCeiling(partial.speedScale);
    const startStopCapScale = this.getStartStopScaleForCeiling(clampedCeiling);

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

      const prevRawLeft = this.rawLeftMotor;
      const prevRawRight = this.rawRightMotor;
      const requestedMag = Math.max(Math.abs(requestedLeft), Math.abs(requestedRight));

      if (nextRaghavMode || requestedMag <= 5 || requestedDir === 'STOP') {
        const hadMotion = Math.abs(this.command.leftMotor) > 3 || Math.abs(this.command.rightMotor) > 3;
        const instantCut = partial.source === 'controller' || partial.source === 'idle';
        this.rawLeftMotor = 0;
        this.rawRightMotor = 0;
        this.movingStartedAt = 0;
        if (!nextRaghavMode && !instantCut && hadMotion) {
          const maxStopPwm = Math.max(10, Math.round(255 * startStopCapScale));
          const capStop = (cur: number, rawPrev: number) => {
            const safeCap = Math.min(maxStopPwm, Math.max(8, Math.round(Math.abs(rawPrev || 255) * startStopCapScale)));
            return Math.abs(cur) > safeCap ? Math.sign(cur) * safeCap : cur;
          };
          this.stopStartLeft = capStop(this.command.leftMotor, prevRawLeft);
          this.stopStartRight = capStop(this.command.rightMotor, prevRawRight);
          this.stopStartedAt = now;
          this.isStopping = true;
        } else {
          this.isStopping = false;
          this.stopStartLeft = 0;
          this.stopStartRight = 0;
        }
      } else {
        const wasStopped =
          this.movingStartedAt === 0 || (Math.abs(prevRawLeft) <= 5 && Math.abs(prevRawRight) <= 5);
        const hardReversal =
          (prevRawLeft * requestedLeft < 0 && prevRawRight * requestedRight < 0) ||
          (this.command.dir === 'FORWARD' && requestedDir === 'BACKWARD') ||
          (this.command.dir === 'BACKWARD' && requestedDir === 'FORWARD');

        this.isStopping = false;
        this.rawLeftMotor = requestedLeft;
        this.rawRightMotor = requestedRight;

        if (wasStopped || hardReversal) {
          this.movingStartedAt = now;
        }
      }

      this.command = {
        ...this.command,
        ...partial,
        dir: requestedDir,
        speedScale: clampedCeiling,
        pan: Math.max(0, Math.min(180, Math.round(partial.pan ?? this.command.pan))),
        tilt: Math.max(0, Math.min(180, Math.round(partial.tilt ?? this.command.tilt))),
        eyeAnim: partial.eyeAnim ?? this.command.eyeAnim,
        lookX: Math.max(-100, Math.min(100, scaledX)),
        lookY: Math.max(-100, Math.min(100, scaledY)),
        raghavMode: nextRaghavMode,
        raghavPhaseMs: nextRaghavPhaseMs,
        timestamp: now,
      };

      const governed = this.computeGovernedMotors(now);
      this.command = {
        ...this.command,
        dir: nextRaghavMode ? requestedDir : governed.left === 0 && governed.right === 0 ? 'STOP' : requestedDir,
        leftMotor: governed.left,
        rightMotor: governed.right,
      };

      if (governed.stillRamping) {
        this.ensureGovernorLoop();
      } else {
        this.stopGovernorLoop();
      }
    } else {
      this.command = {
        ...this.command,
        ...partial,
        speedScale: clampedCeiling,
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

    const urgent = this.command.dir === 'STOP' || partial.laser !== undefined;
    this.emitHardwarePacket(urgent);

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

