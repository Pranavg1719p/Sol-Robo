import { FilesetResolver, HandLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

export type PianoSensitivity = 'easy' | 'normal' | 'sharp';
export type PianoMappingOrder = 'spatial' | 'anatomical';

export type FingerName = 'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky';

export interface FingerSlotState {
  slotIndex: number; // 0..9 matching the 10 piano keys
  handSide: 'L' | 'R';
  fingerName: FingerName;
  pressed: boolean;
  flex: number; // 0..1 normalized press depth
  x: number; // mirrored/display normalized 0..1
  y: number; // normalized 0..1
}

const FINGER_SPECS: Array<{
  name: FingerName;
  mcp: number;
  pip: number;
  tip: number;
}> = [
  { name: 'Thumb', mcp: 2, pip: 3, tip: 4 },
  { name: 'Index', mcp: 5, pip: 6, tip: 8 },
  { name: 'Middle', mcp: 9, pip: 10, tip: 12 },
  { name: 'Ring', mcp: 13, pip: 14, tip: 16 },
  { name: 'Pinky', mcp: 17, pip: 18, tip: 20 },
];

const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const SENSITIVITY_THRESHOLDS: Record<PianoSensitivity, { press: number; release: number }> = {
  easy: { press: 0.35, release: 0.21 },
  normal: { press: 0.46, release: 0.30 },
  sharp: { press: 0.57, release: 0.38 },
};

function dist3(a: NormalizedLandmark, b: NormalizedLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z - b.z) * 0.45;
  return Math.hypot(dx, dy, dz);
}

function dist2(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Gentle, responsive 0..1 press metric for Thumb:
 * triggers easily on a light inward tap toward index/middle OR a slight downward dip
 * without forcing uncomfortable extreme thumb bending.
 */
function computeThumbFlex(lm: NormalizedLandmark[]): number {
  const wrist = lm[0];
  const mcp = lm[2];
  const ip = lm[3];
  const tip = lm[4];
  const indexMcp = lm[5];
  const middleMcp = lm[9];
  const pinkyMcp = lm[17];
  const palmLen = Math.max(0.06, dist2(middleMcp, wrist));

  // 1. Light IP joint bend (even a mild ~22-30 deg flex scores strongly)
  const v1x = ip.x - mcp.x;
  const v1y = ip.y - mcp.y;
  const v1z = (ip.z - mcp.z) * 0.45;
  const v2x = tip.x - ip.x;
  const v2y = tip.y - ip.y;
  const v2z = (tip.z - ip.z) * 0.45;
  const n1 = Math.hypot(v1x, v1y, v1z) || 1e-4;
  const n2 = Math.hypot(v2x, v2y, v2z) || 1e-4;
  const cosAng = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2)));
  const curlScore = Math.max(0, Math.min(1, (0.94 - cosAng) / 0.24));

  // 2. Gentle inward tap toward index/middle knuckles (2D stable against depth noise)
  const tipToIndex = dist2(tip, indexMcp) / palmLen;
  const tipToMiddle = dist2(tip, middleMcp) / palmLen;
  const tipToPinky = dist2(tip, pinkyMcp) / palmLen;
  const inwardIndex = Math.max(0, Math.min(1, (0.60 - tipToIndex) / 0.22));
  const inwardMiddle = Math.max(0, Math.min(1, (0.90 - tipToMiddle) / 0.26));
  const inwardPinky = Math.max(0, Math.min(1, (1.14 - tipToPinky) / 0.34));
  const inwardScore = Math.max(inwardIndex, inwardMiddle, inwardPinky);

  // 3. Light vertical downward tap of thumb tip below thumb MCP (like pressing a piano key)
  const relDip = (tip.y - mcp.y) / palmLen;
  const dipScore = Math.max(0, Math.min(1, (relDip + 0.02) / 0.20));

  // Dominant cue leads so the user only needs ONE small natural thumb motion, not all 3 at once
  const peak = Math.max(curlScore, inwardScore, dipScore);
  const avg = (curlScore + inwardScore + dipScore) / 3;
  return Math.max(0, Math.min(1, peak * 0.78 + avg * 0.22));
}

/**
 * Scale-invariant 0..1 finger press metric for Index, Middle, Ring, Pinky.
 */
function computeFingerFlex(lm: NormalizedLandmark[], mcpIdx: number, pipIdx: number, tipIdx: number): number {
  const wrist = lm[0];
  const mcp = lm[mcpIdx];
  const pip = lm[pipIdx];
  const tip = lm[tipIdx];

  const v1x = pip.x - mcp.x;
  const v1y = pip.y - mcp.y;
  const v1z = (pip.z - mcp.z) * 0.5;
  const v2x = tip.x - pip.x;
  const v2y = tip.y - pip.y;
  const v2z = (tip.z - pip.z) * 0.5;

  const n1 = Math.hypot(v1x, v1y, v1z) || 1e-4;
  const n2 = Math.hypot(v2x, v2y, v2z) || 1e-4;
  const cosAng = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (n1 * n2)));
  const curlComponent = Math.max(0, Math.min(1, (0.88 - cosAng) / 0.65));

  const tipWrist = dist3(tip, wrist);
  const pipWrist = Math.max(0.03, dist3(pip, wrist));
  const ratio = tipWrist / pipWrist;
  const shortenComponent = Math.max(0, Math.min(1, (1.30 - ratio) / 0.36));

  const palmLen = Math.max(0.06, dist2(lm[9], wrist));
  const dipComponent = Math.max(0, Math.min(1, ((tip.y - pip.y) / palmLen + 0.1) / 0.45));

  return Math.max(0, Math.min(1, curlComponent * 0.5 + shortenComponent * 0.35 + dipComponent * 0.15));
}

// Recreate cached HandLandmarker for numHands = 2 (both hands / 10 fingers)
let cachedDualHandLandmarkerPromise: Promise<HandLandmarker> | null = null;

async function getDualHandLandmarker(): Promise<HandLandmarker> {
  if (cachedDualHandLandmarkerPromise) return cachedDualHandLandmarkerPromise;

  cachedDualHandLandmarkerPromise = (async () => {
    const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
    try {
      return await Promise.race([
        HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/mediapipe/hand_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('GPU delegate init timeout')), 7000)
        ),
      ]);
    } catch {
      return await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: '/mediapipe/hand_landmarker.task',
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
    }
  })().catch((err) => {
    cachedDualHandLandmarkerPromise = null;
    throw err;
  });

  return cachedDualHandLandmarkerPromise;
}

export interface AirPianoTrackerOptions {
  videoEl: HTMLVideoElement;
  canvasEl: HTMLCanvasElement;
  mirrored: boolean;
  getKeyLabels: () => string[];
  getSensitivity: () => PianoSensitivity;
  getMappingOrder: () => PianoMappingOrder;
  onNotePress: (slotIndex: number, velocity: number, fingerMeta?: FingerSlotState) => void;
  onNoteRelease: (slotIndex: number) => void;
  onStatus?: (handCount: number, slots: FingerSlotState[]) => void;
  onReady?: () => void;
  onError?: (message: string) => void;
}

export class AirPianoTracker {
  private disposed = false;
  private rafId: number | null = null;
  private lastVideoTime = -1;
  private smoothedFlex = new Array<number>(10).fill(0);
  private slotPressed = new Array<boolean>(10).fill(false);
  private lastTriggerAt = new Array<number>(10).fill(0);

  public async start(opts: AirPianoTrackerOptions) {
    this.disposed = false;
    try {
      const landmarker = await getDualHandLandmarker();
      if (this.disposed) return;
      opts.onReady?.();

      const loop = () => {
        if (this.disposed) return;
        const vid = opts.videoEl;
        const canvas = opts.canvasEl;

        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          if (canvas.width !== vid.clientWidth || canvas.height !== vid.clientHeight) {
            if (vid.clientWidth > 0 && vid.clientHeight > 0) {
              canvas.width = vid.clientWidth;
              canvas.height = vid.clientHeight;
            }
          }

          const vTime = vid.currentTime;
          if (vTime !== this.lastVideoTime) {
            this.lastVideoTime = vTime;
            const nowMs = performance.now();
            try {
              const result = landmarker.detectForVideo(vid, nowMs);
              this.processResult(result.landmarks || [], nowMs, opts);
            } catch {
              // Skip transient frame/GPU timestamp errors without killing RAF loop
            }
          }
        }

        this.rafId = requestAnimationFrame(loop);
      };

      this.rafId = requestAnimationFrame(loop);
    } catch (err) {
      if (!this.disposed) {
        opts.onError?.(err instanceof Error ? err.message : 'Hand tracker failed to load');
      }
    }
  }

  private processResult(handsLandmarks: NormalizedLandmark[][], nowMs: number, opts: AirPianoTrackerOptions) {
    const canvas = opts.canvasEl;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    if (ctx && w > 0 && h > 0) {
      ctx.clearRect(0, 0, w, h);
    }

    const validHands = handsLandmarks.filter((lm) => lm && lm.length >= 21);
    if (validHands.length === 0) {
      for (let i = 0; i < 10; i++) {
        this.smoothedFlex[i] *= 0.7;
        if (this.slotPressed[i]) {
          this.slotPressed[i] = false;
          opts.onNoteRelease(i);
        }
      }
      opts.onStatus?.(0, []);
      return;
    }

    // Project normalized MediaPipe [0..1] coords to match CSS object-cover video sizing accurately
    const vw = opts.videoEl.videoWidth || w || 640;
    const vh = opts.videoEl.videoHeight || h || 480;
    const scale = Math.max(w / vw, h / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const offsetX = (w - drawW) / 2;
    const offsetY = (h - drawH) / 2;
    const toScreenNormX = (nx: number) => (opts.mirrored ? 1 - nx : nx);
    const toCanvasX = (nx: number) => offsetX + toScreenNormX(nx) * drawW;
    const toCanvasY = (ny: number) => offsetY + ny * drawH;

    interface RawMeasuredFinger {
      fingerName: FingerName;
      flex: number;
      x: number;
      rawX: number;
      y: number;
    }

    interface MeasuredHand {
      lm: NormalizedLandmark[];
      centerX: number;
      handSide: 'L' | 'R';
      fingers: RawMeasuredFinger[];
    }

    const measuredHands: MeasuredHand[] = validHands.map((lm) => {
      const centerX = toScreenNormX(lm[9].x);
      const fingers: RawMeasuredFinger[] = FINGER_SPECS.map((spec) => {
        const flex =
          spec.name === 'Thumb'
            ? computeThumbFlex(lm)
            : computeFingerFlex(lm, spec.mcp, spec.pip, spec.tip);
        const tip = lm[spec.tip];
        return {
          fingerName: spec.name,
          flex,
          x: toScreenNormX(tip.x),
          rawX: tip.x,
          y: tip.y,
        };
      });
      return {
        lm,
        centerX,
        handSide: centerX < 0.5 ? 'L' : 'R',
        fingers,
      };
    });

    // When 2 hands are detected, ensure left-most hand maps to L (slots 0..4) and right-most maps to R (slots 5..9)
    if (measuredHands.length === 2) {
      measuredHands.sort((a, b) => a.centerX - b.centerX);
      measuredHands[0].handSide = 'L';
      measuredHands[1].handSide = 'R';
    }

    const thresh = SENSITIVITY_THRESHOLDS[opts.getSensitivity()];
    const labels = opts.getKeyLabels();
    const mappingOrder = opts.getMappingOrder();

    const activeSlotsThisFrame = new Set<number>();
    const allSlotStates: Array<FingerSlotState & { rawX: number; pressThresh: number }> = [];

    for (const hand of measuredHands) {
      const baseSlot = hand.handSide === 'L' ? 0 : 5;
      let ordered: RawMeasuredFinger[];
      if (mappingOrder === 'spatial') {
        ordered = [...hand.fingers].sort((a, b) => a.x - b.x);
      } else {
        const orderNames: FingerName[] =
          hand.handSide === 'L'
            ? ['Pinky', 'Ring', 'Middle', 'Index', 'Thumb']
            : ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
        ordered = orderNames
          .map((nm) => hand.fingers.find((f) => f.fingerName === nm)!)
          .filter(Boolean);
      }

      ordered.forEach((f, localIdx) => {
        const slotIdx = baseSlot + localIdx;
        activeSlotsThisFrame.add(slotIdx);

        const prevSmooth = this.smoothedFlex[slotIdx];
        const smooth = prevSmooth * 0.40 + f.flex * 0.60;
        this.smoothedFlex[slotIdx] = smooth;

        // Slightly lighter thresholds for Thumb so small natural taps trigger cleanly
        const pressLim = f.fingerName === 'Thumb' ? thresh.press * 0.85 : thresh.press;
        const releaseLim = f.fingerName === 'Thumb' ? thresh.release * 0.85 : thresh.release;

        let pressed = this.slotPressed[slotIdx];
        const slotMeta: FingerSlotState = {
          slotIndex: slotIdx,
          handSide: hand.handSide,
          fingerName: f.fingerName,
          pressed,
          flex: smooth,
          x: f.x,
          y: f.y,
        };

        if (!pressed && smooth >= pressLim && nowMs - this.lastTriggerAt[slotIdx] >= 90) {
          pressed = true;
          this.slotPressed[slotIdx] = true;
          this.lastTriggerAt[slotIdx] = nowMs;
          slotMeta.pressed = true;
          const vel = Math.max(0.55, Math.min(1, 0.5 + (smooth - pressLim) * 1.4));
          opts.onNotePress(slotIdx, vel, slotMeta);
        } else if (pressed && smooth <= releaseLim) {
          pressed = false;
          this.slotPressed[slotIdx] = false;
          slotMeta.pressed = false;
          opts.onNoteRelease(slotIdx);
        }

        allSlotStates.push({ ...slotMeta, rawX: f.rawX, pressThresh: pressLim });
      });
    }

    // Release any slot whose hand left the camera frame
    for (let i = 0; i < 10; i++) {
      if (!activeSlotsThisFrame.has(i)) {
        this.smoothedFlex[i] *= 0.65;
        if (this.slotPressed[i]) {
          this.slotPressed[i] = false;
          opts.onNoteRelease(i);
        }
      }
    }

    // Draw clean tactical wireframe + 10 fingertip key badges on canvas
    if (ctx && w > 0 && h > 0) {
      // Center divider between Left Hand (Keys 1-5) & Right Hand (Keys 6-10)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const hand of measuredHands) {
        ctx.strokeStyle = hand.handSide === 'L' ? 'rgba(56, 189, 248, 0.36)' : 'rgba(251, 191, 36, 0.36)';
        ctx.lineWidth = 2;
        for (const [a, b] of HAND_CONNECTIONS) {
          const pa = hand.lm[a];
          const pb = hand.lm[b];
          ctx.beginPath();
          ctx.moveTo(toCanvasX(pa.x), toCanvasY(pa.y));
          ctx.lineTo(toCanvasX(pb.x), toCanvasY(pb.y));
          ctx.stroke();
        }
      }

      for (const slot of allSlotStates) {
        const px = Math.max(16, Math.min(w - 16, toCanvasX(slot.rawX)));
        const py = Math.max(20, Math.min(h - 16, toCanvasY(slot.y)));
        const radius = slot.pressed ? 15 : 11;
        const accent = slot.handSide === 'L' ? '#38bdf8' : '#fbbf24';

        // Outer progress arc
        ctx.beginPath();
        ctx.arc(px, py, radius + 3.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, slot.flex / slot.pressThresh));
        ctx.strokeStyle = slot.pressed ? accent : 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Core dot
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fillStyle = slot.pressed ? accent : 'rgba(10, 10, 10, 0.86)';
        ctx.fill();
        ctx.strokeStyle = slot.pressed ? '#ffffff' : 'rgba(255,255,255,0.72)';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        // Note label inside fingertip badge
        const noteTag = labels[slot.slotIndex] || `${slot.slotIndex + 1}`;
        ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = slot.pressed ? '#000000' : '#ffffff';
        ctx.fillText(noteTag, px, py);
      }
    }

    opts.onStatus?.(measuredHands.length, allSlotStates);
  }

  public dispose() {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (let i = 0; i < 10; i++) {
      this.slotPressed[i] = false;
      this.smoothedFlex[i] = 0;
    }
  }
}
