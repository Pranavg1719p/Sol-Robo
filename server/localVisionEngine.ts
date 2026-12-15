import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

export interface LocalObstacleBox {
  label: string;
  zone: 'left' | 'center' | 'right';
  severity: 'low' | 'high';
  avoidAction: 'veer_left' | 'veer_right' | 'reverse' | 'clear';
  distanceM: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LocalTargetBox {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  confidence: number;
  distanceM: number;
  label: string;
}

export interface LocalRouteLeg {
  index: number;
  totalLegs: number;
  label: string;
  dir: 'FORWARD' | 'LEFT' | 'RIGHT';
  targetMeters: number;
  durationMs: number;
  elapsedMs: number;
  traveledMeters: number;
}

export interface LocalVisionFrameAnalysis {
  wayClear: boolean;
  leftBlocked: boolean;
  centerBlocked: boolean;
  rightBlocked: boolean;
  leftDistM: number;
  centerDistM: number;
  rightDistM: number;
  nearestObstacleDistM: number;
  avoidanceActive: boolean;
  avoidanceDir: 'CLEAR' | 'VEER_LEFT' | 'VEER_RIGHT' | 'REVERSE';
  obstacleAlert: string;
  obstacles: LocalObstacleBox[];
  targetSeen: boolean;
  targetReached: boolean;
  targetBox: LocalTargetBox | null;
  routeLeg: LocalRouteLeg;
  recommendedDir: 'FORWARD' | 'BACKWARD' | 'LEFT' | 'RIGHT' | 'STOP';
  sceneSummary: string;
}

interface RouteLegDef {
  label: string;
  dir: 'FORWARD' | 'LEFT' | 'RIGHT';
  targetMeters: number;
  durationMs: number;
}

// Fixed deterministic patrol road: 10m Forward -> Right -> Forward -> Left -> Forward -> Right
const FIXED_ROUTE_LEGS: RouteLegDef[] = [
  { label: '10m Straight Road', dir: 'FORWARD', targetMeters: 10.0, durationMs: 20000 },
  { label: 'Turn Right', dir: 'RIGHT', targetMeters: 0, durationMs: 1450 },
  { label: '5m Straight Road', dir: 'FORWARD', targetMeters: 5.0, durationMs: 10000 },
  { label: 'Turn Left', dir: 'LEFT', targetMeters: 0, durationMs: 1450 },
  { label: '5m Straight Road', dir: 'FORWARD', targetMeters: 5.0, durationMs: 10000 },
  { label: 'Turn Right', dir: 'RIGHT', targetMeters: 0, durationMs: 1450 },
];

const OBSTACLE_TRIGGER_DISTANCE_M = 1.0; // Only change direction when obstacle is within 1.0m
const BOTTLE_REACH_HEIGHT_FRAC = 0.44;
const BOTTLE_REACH_AREA_FRAC = 0.15;

interface RGBFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

function decodeToSmallRgb(buffer: Buffer, targetW = 96, targetH = 72): RGBFrame | null {
  try {
    let srcW = 0;
    let srcH = 0;
    let rgba: Uint8Array;

    const isPng =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;

    if (isPng) {
      const png = PNG.sync.read(buffer);
      srcW = png.width;
      srcH = png.height;
      rgba = png.data;
    } else {
      const dec = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
      srcW = dec.width;
      srcH = dec.height;
      rgba = dec.data;
    }

    if (srcW < 8 || srcH < 8) return null;

    const out = new Uint8Array(targetW * targetH * 3);
    for (let y = 0; y < targetH; y++) {
      const sy = Math.min(srcH - 1, Math.floor((y * srcH) / targetH));
      for (let x = 0; x < targetW; x++) {
        const sx = Math.min(srcW - 1, Math.floor((x * srcW) / targetW));
        const si = (sy * srcW + sx) * 4;
        const di = (y * targetW + x) * 3;
        out[di] = rgba[si];
        out[di + 1] = rgba[si + 1];
        out[di + 2] = rgba[si + 2];
      }
    }
    return { width: targetW, height: targetH, data: out };
  } catch {
    return null;
  }
}

function estimateDistanceFromBottomY(bottomNorm: number, spanNorm: number): number {
  // Bottom edge closer to bottom of camera image (y -> 1.0) = closer physical distance to robot wheels
  const clamped = Math.max(0.28, Math.min(0.99, bottomNorm));
  const rawDist = 2.6 - (clamped - 0.28) * 3.1 - Math.min(0.35, spanNorm * 0.45);
  return Number(Math.max(0.25, Math.min(3.5, rawDist)).toFixed(2));
}

class LocalVisionNavigatorEngine {
  private currentLegIdx = 0;
  private legElapsedMs = 0;
  private lastTickMs = 0;
  private bottleConfirmStreak = 0;
  private reachConfirmStreak = 0;
  private bottleSearchLockAt = 0;

  public resetRoute() {
    this.currentLegIdx = 0;
    this.legElapsedMs = 0;
    this.lastTickMs = Date.now();
    this.bottleConfirmStreak = 0;
    this.reachConfirmStreak = 0;
    this.bottleSearchLockAt = 0;
  }

  private getCurrentLegSnapshot(advanceIfDriving: boolean): LocalRouteLeg {
    const now = Date.now();
    const dt = this.lastTickMs > 0 ? Math.min(1200, Math.max(0, now - this.lastTickMs)) : 0;
    this.lastTickMs = now;

    if (advanceIfDriving) {
      this.legElapsedMs += dt;
      const curDef = FIXED_ROUTE_LEGS[this.currentLegIdx];
      if (this.legElapsedMs >= curDef.durationMs) {
        this.currentLegIdx = (this.currentLegIdx + 1) % FIXED_ROUTE_LEGS.length;
        this.legElapsedMs = 0;
      }
    }

    const def = FIXED_ROUTE_LEGS[this.currentLegIdx];
    const progress = def.durationMs > 0 ? Math.min(1, this.legElapsedMs / def.durationMs) : 0;
    return {
      index: this.currentLegIdx + 1,
      totalLegs: FIXED_ROUTE_LEGS.length,
      label: def.label,
      dir: def.dir,
      targetMeters: def.targetMeters,
      durationMs: def.durationMs,
      elapsedMs: Math.round(this.legElapsedMs),
      traveledMeters: Number((def.targetMeters * progress).toFixed(1)),
    };
  }

  public analyzeFrame(
    imageBase64OrBuf: string | Buffer,
    requestedTarget = 'bottle',
    advanceFixedRoute = true
  ): LocalVisionFrameAnalysis {
    const buf = Buffer.isBuffer(imageBase64OrBuf)
      ? imageBase64OrBuf
      : Buffer.from(imageBase64OrBuf.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ''), 'base64');

    const frame = decodeToSmallRgb(buf, 96, 72);
    if (!frame) {
      const leg = this.getCurrentLegSnapshot(false);
      return {
        wayClear: true,
        leftBlocked: false,
        centerBlocked: false,
        rightBlocked: false,
        leftDistM: 2.5,
        centerDistM: 2.5,
        rightDistM: 2.5,
        nearestObstacleDistM: 2.5,
        avoidanceActive: false,
        avoidanceDir: 'CLEAR',
        obstacleAlert: '',
        obstacles: [],
        targetSeen: false,
        targetReached: false,
        targetBox: null,
        routeLeg: leg,
        recommendedDir: leg.dir,
        sceneSummary: `Fixed road: ${leg.label}`,
      };
    }

    const { width: W, height: H, data } = frame;
    const lum = new Float32Array(W * H);
    const sat = new Float32Array(W * H);

    for (let i = 0, p = 0; i < W * H; i++, p += 3) {
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      sat[i] = mx > 12 ? (mx - mn) / mx : 0;
    }

    // 1. Sample lower-bottom floor reference color (y: 0.80..0.96, center strip)
    let floorR = 0;
    let floorG = 0;
    let floorB = 0;
    let floorLum = 0;
    let floorSamples = 0;
    for (let y = Math.floor(H * 0.82); y < Math.floor(H * 0.96); y++) {
      for (let x = Math.floor(W * 0.30); x < Math.floor(W * 0.70); x++) {
        const idx = y * W + x;
        const p = idx * 3;
        floorR += data[p];
        floorG += data[p + 1];
        floorB += data[p + 2];
        floorLum += lum[idx];
        floorSamples++;
      }
    }
    if (floorSamples > 0) {
      floorR /= floorSamples;
      floorG /= floorSamples;
      floorB /= floorSamples;
      floorLum /= floorSamples;
    }

    // 2. Compute per-pixel edge magnitude + foreground contrast map
    const obsScore = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const gx = Math.abs(lum[i + 1] - lum[i - 1]);
        const gy = Math.abs(lum[i + W] - lum[i - W]);
        const edge = Math.min(255, gx + gy);
        const p = i * 3;
        const colorDiff =
          (Math.abs(data[p] - floorR) + Math.abs(data[p + 1] - floorG) + Math.abs(data[p + 2] - floorB)) / 3;
        obsScore[i] = edge * 0.58 + colorDiff * 0.42;
      }
    }

    // 3. Evaluate 3 driving lanes (Left / Center / Right) for obstacle extent & 1.0m distance threshold
    const lanes: Array<{ zone: 'left' | 'center' | 'right'; x0: number; x1: number }> = [
      { zone: 'left', x0: Math.floor(W * 0.04), x1: Math.floor(W * 0.33) },
      { zone: 'center', x0: Math.floor(W * 0.33), x1: Math.floor(W * 0.67) },
      { zone: 'right', x0: Math.floor(W * 0.67), x1: Math.floor(W * 0.96) },
    ];

    const laneStats = lanes.map((lane) => {
      const scanY0 = Math.floor(H * 0.30);
      const scanY1 = Math.floor(H * 0.94);
      let lowestOccupiedRow = scanY0;
      let highestOccupiedRow = scanY1;
      let activeRows = 0;
      let nearScoreSum = 0;
      let nearRows = 0;

      for (let y = scanY0; y < scanY1; y++) {
        let rowScore = 0;
        let strongCols = 0;
        const cols = lane.x1 - lane.x0;
        for (let x = lane.x0; x < lane.x1; x++) {
          const sc = obsScore[y * W + x];
          rowScore += sc;
          if (sc > 28) strongCols++;
        }
        const avgRow = rowScore / Math.max(1, cols);
        const fracStrong = strongCols / Math.max(1, cols);
        const rowOccupied = avgRow > 24 || fracStrong > 0.34;
        if (rowOccupied) {
          activeRows++;
          if (y < highestOccupiedRow) highestOccupiedRow = y;
          if (y > lowestOccupiedRow) lowestOccupiedRow = y;
        }
        if (y >= Math.floor(H * 0.60)) {
          nearScoreSum += avgRow;
          nearRows++;
        }
      }

      const bottomNorm = lowestOccupiedRow / H;
      const topNorm = Math.min(bottomNorm - 0.06, highestOccupiedRow / H);
      const spanNorm = Math.max(0.08, bottomNorm - topNorm);
      const avgNearScore = nearScoreSum / Math.max(1, nearRows);
      const occupiedFrac = activeRows / Math.max(1, scanY1 - scanY0);

      // Significant object in lane: must have continuous structure rather than floor texture noise
      const hasSolidObject = occupiedFrac > 0.24 && (avgNearScore > 22 || bottomNorm >= 0.62);
      const distanceM = hasSolidObject
        ? estimateDistanceFromBottomY(bottomNorm, spanNorm)
        : Number(Math.max(1.35, 2.7 - occupiedFrac * 2.0).toFixed(2));

      // Within 1.0m length threshold -> requires avoidance!
      const within1m = hasSolidObject && distanceM <= OBSTACLE_TRIGGER_DISTANCE_M;

      return {
        zone: lane.zone,
        x0: lane.x0 / W,
        w: (lane.x1 - lane.x0) / W,
        topNorm,
        spanNorm,
        bottomNorm,
        distanceM,
        hasSolidObject,
        within1m,
        avgNearScore,
      };
    });

    const leftLane = laneStats[0];
    const centerLane = laneStats[1];
    const rightLane = laneStats[2];

    const obstacles: LocalObstacleBox[] = laneStats
      .filter((l) => l.hasSolidObject)
      .map((l) => ({
        label: l.within1m ? `Obstacle ${l.distanceM.toFixed(1)}m` : `Far Obj ${l.distanceM.toFixed(1)}m`,
        zone: l.zone,
        severity: l.within1m ? 'high' : 'low',
        avoidAction: !l.within1m
          ? 'clear'
          : l.zone === 'center'
          ? leftLane.distanceM >= rightLane.distanceM
            ? 'veer_left'
            : 'veer_right'
          : l.zone === 'left'
          ? 'veer_right'
          : 'veer_left',
        distanceM: l.distanceM,
        x: Number(l.x0.toFixed(2)),
        y: Number(Math.max(0.18, l.topNorm).toFixed(2)),
        w: Number(l.w.toFixed(2)),
        h: Number(Math.min(0.76, l.spanNorm).toFixed(2)),
      }));

    // 4. Local Upright Bottle / Container Silhouette Detector (Zero AI API!)
    const targetLower = requestedTarget.trim().toLowerCase();
    const lookingForBottleLike =
      !targetLower ||
      targetLower.includes('bottle') ||
      targetLower.includes('flask') ||
      targetLower.includes('cup') ||
      targetLower.includes('can') ||
      targetLower.includes('mug');

    let bestCandidate: LocalTargetBox | null = null;

    if (lookingForBottleLike) {
      // Column-wise upright salience & contrast projection in central search field (x: 0.08..0.92, y: 0.14..0.92)
      const colStrength = new Float32Array(W);
      const colTop = new Int16Array(W).fill(H);
      const colBot = new Int16Array(W).fill(0);

      for (let x = 4; x < W - 4; x++) {
        let sum = 0;
        let runTop = H;
        let runBot = 0;
        let activePixels = 0;
        for (let y = Math.floor(H * 0.14); y < Math.floor(H * 0.92); y++) {
          const i = y * W + x;
          const p = i * 3;
          const vertEdge = Math.abs(lum[i + 1] - lum[i - 1]);
          const bgContrast =
            (Math.abs(data[p] - floorR) + Math.abs(data[p + 1] - floorG) + Math.abs(data[p + 2] - floorB)) / 3;
          // Distinct colored plastic/metal bottle OR strong vertical edges + specular streak
          const isBottleCue = sat[i] > 0.24 || vertEdge > 18 || (bgContrast > 36 && Math.abs(lum[i] - floorLum) > 28);
          if (isBottleCue) {
            activePixels++;
            if (y < runTop) runTop = y;
            if (y > runBot) runBot = y;
            sum += vertEdge * 0.45 + sat[i] * 95 + bgContrast * 0.25;
          }
        }
        colStrength[x] = activePixels >= 8 ? sum / Math.max(1, runBot - runTop + 1) : 0;
        colTop[x] = runTop;
        colBot[x] = runBot;
      }

      // Slide candidate vertical windows matching cylindrical bottle proportions
      const candidateWidths = [6, 9, 13, 18, 24, 30];
      let bestScore = 0;

      for (const cw of candidateWidths) {
        for (let x0 = 6; x0 <= W - 6 - cw; x0 += 2) {
          let innerTop = H;
          let innerBot = 0;
          let innerSum = 0;
          let activeCols = 0;
          for (let x = x0; x < x0 + cw; x++) {
            if (colStrength[x] > 18) {
              activeCols++;
              innerSum += colStrength[x];
              if (colTop[x] < innerTop) innerTop = colTop[x];
              if (colBot[x] > innerBot) innerBot = colBot[x];
            }
          }
          if (activeCols < Math.max(4, Math.floor(cw * 0.55))) continue;
          const ch = innerBot - innerTop;
          if (ch < 12) continue;

          const aspect = ch / cw;
          // Bottles stand taller than wide: ~1.4x to ~4.8x
          if (aspect < 1.38 || aspect > 5.0) continue;

          // Verify bottle silhouette edge contrast against left & right outside borders
          let borderStrength = 0;
          let borderCnt = 0;
          for (let bx = Math.max(2, x0 - 4); bx < x0; bx++) {
            borderStrength += colStrength[bx];
            borderCnt++;
          }
          for (let bx = x0 + cw; bx < Math.min(W - 2, x0 + cw + 4); bx++) {
            borderStrength += colStrength[bx];
            borderCnt++;
          }
          const avgInner = innerSum / Math.max(1, activeCols);
          const avgBorder = borderStrength / Math.max(1, borderCnt);
          const isolation = avgInner - avgBorder * 0.82;
          if (isolation < 12) continue;

          // Check classic bottle neck taper: top 26% narrower active width than middle 40-78%
          const yNeckEnd = innerTop + Math.floor(ch * 0.28);
          const yBodyStart = innerTop + Math.floor(ch * 0.36);
          const yBodyEnd = innerTop + Math.floor(ch * 0.80);
          let neckWidthSum = 0;
          let neckRows = 0;
          let bodyWidthSum = 0;
          let bodyRows = 0;
          for (let y = innerTop; y <= innerBot; y++) {
            let rowAct = 0;
            for (let x = x0; x < x0 + cw; x++) {
              const idx = y * W + x;
              if (sat[idx] > 0.18 || Math.abs(lum[idx] - floorLum) > 22 || obsScore[idx] > 24) {
                rowAct++;
              }
            }
            if (y <= yNeckEnd) {
              neckWidthSum += rowAct;
              neckRows++;
            } else if (y >= yBodyStart && y <= yBodyEnd) {
              bodyWidthSum += rowAct;
              bodyRows++;
            }
          }
          const avgNeckW = neckWidthSum / Math.max(1, neckRows);
          const avgBodyW = bodyWidthSum / Math.max(1, bodyRows);
          const hasTaper = avgBodyW >= 3 && avgNeckW <= avgBodyW * 0.92;
          const aspectBonus = aspect >= 1.7 && aspect <= 3.6 ? 1.25 : 0.9;
          const totalScore = isolation * (hasTaper ? 1.35 : 0.85) * aspectBonus;

          if (totalScore > bestScore && totalScore >= 24) {
            bestScore = totalScore;
            const normX = x0 / W;
            const normY = innerTop / H;
            const normW = cw / W;
            const normH = ch / H;
            const distM = Number(Math.max(0.22, Math.min(2.8, 0.95 / Math.max(0.22, normH * 1.45))).toFixed(2));
            bestCandidate = {
              x: Number(normX.toFixed(3)),
              y: Number(normY.toFixed(3)),
              w: Number(normW.toFixed(3)),
              h: Number(normH.toFixed(3)),
              cx: Number((normX + normW / 2).toFixed(3)),
              cy: Number((normY + normH / 2).toFixed(3)),
              confidence: Number(Math.min(0.95, 0.48 + (totalScore - 24) / 80).toFixed(2)),
              distanceM: distM,
              label: requestedTarget || 'bottle',
            };
          }
        }
      }
    }

    if (bestCandidate) {
      this.bottleConfirmStreak = Math.min(8, this.bottleConfirmStreak + 1);
      this.bottleSearchLockAt = Date.now();
    } else if (Date.now() - this.bottleSearchLockAt > 1200) {
      this.bottleConfirmStreak = 0;
    }

    const targetSeen = Boolean(bestCandidate && this.bottleConfirmStreak >= 2);
    const activeTargetBox = targetSeen ? bestCandidate : null;

    // 5. Reached Bottle Check (Follow till reached -> then STOP & "Mill gayaa!")
    let targetReached = false;
    if (activeTargetBox) {
      const boxArea = activeTargetBox.w * activeTargetBox.h;
      const isCloseEnough =
        activeTargetBox.h >= BOTTLE_REACH_HEIGHT_FRAC ||
        boxArea >= BOTTLE_REACH_AREA_FRAC ||
        activeTargetBox.distanceM <= 0.45;
      if (isCloseEnough) {
        this.reachConfirmStreak++;
      } else {
        this.reachConfirmStreak = Math.max(0, this.reachConfirmStreak - 1);
      }
      targetReached = this.reachConfirmStreak >= 2;
    } else {
      this.reachConfirmStreak = 0;
    }

    // 6. Decide Obstacle Avoidance (ONLY if obstacle <= 1.0m) vs Bottle Follow vs Fixed Route
    const nearestObstacleDistM = Math.min(leftLane.distanceM, centerLane.distanceM, rightLane.distanceM);
    let avoidanceDir: 'CLEAR' | 'VEER_LEFT' | 'VEER_RIGHT' | 'REVERSE' = 'CLEAR';
    let avoidanceActive = false;
    let obstacleAlert = '';

    // Only avoid if center lane (or both front corners) blocked at <= 1.0m!
    const frontBlockedWithin1m =
      centerLane.within1m ||
      (leftLane.within1m && leftLane.distanceM <= 0.85) ||
      (rightLane.within1m && rightLane.distanceM <= 0.85);

    if (frontBlockedWithin1m && !targetReached) {
      avoidanceActive = true;
      if (centerLane.within1m && leftLane.within1m && rightLane.within1m && centerLane.distanceM <= 0.72) {
        avoidanceDir = 'REVERSE';
        obstacleAlert = `Path blocked ${centerLane.distanceM.toFixed(1)}m — reversing`;
      } else if (leftLane.distanceM >= rightLane.distanceM && !leftLane.within1m) {
        avoidanceDir = 'VEER_LEFT';
        obstacleAlert = `Obstacle @ ${centerLane.distanceM.toFixed(1)}m (<=1m) — turning LEFT`;
      } else if (!rightLane.within1m) {
        avoidanceDir = 'VEER_RIGHT';
        obstacleAlert = `Obstacle @ ${centerLane.distanceM.toFixed(1)}m (<=1m) — turning RIGHT`;
      } else {
        avoidanceDir = leftLane.distanceM >= rightLane.distanceM ? 'VEER_LEFT' : 'VEER_RIGHT';
        obstacleAlert = `Obstacle @ ${nearestObstacleDistM.toFixed(1)}m (<=1m) — changing direction`;
      }
    }

    // Compute recommended driving command:
    // Priority 1: If bottle REACHED -> STOP!
    // Priority 2: If obstacle within <= 1.0m -> Avoid obstacle!
    // Priority 3: If bottle SEEN -> Follow bottle until reached!
    // Priority 4: Run Fixed Road leg!
    const onFixedRoad = !targetReached && !targetSeen && !avoidanceActive;
    const routeLeg = this.getCurrentLegSnapshot(advanceFixedRoute && onFixedRoad);

    let recommendedDir: 'FORWARD' | 'BACKWARD' | 'LEFT' | 'RIGHT' | 'STOP' = routeLeg.dir;
    if (targetReached) {
      recommendedDir = 'STOP';
    } else if (avoidanceActive) {
      recommendedDir =
        avoidanceDir === 'REVERSE'
          ? 'BACKWARD'
          : avoidanceDir === 'VEER_LEFT'
          ? 'LEFT'
          : 'RIGHT';
    } else if (targetSeen && activeTargetBox) {
      if (activeTargetBox.cx < 0.36) recommendedDir = 'LEFT';
      else if (activeTargetBox.cx > 0.64) recommendedDir = 'RIGHT';
      else recommendedDir = 'FORWARD';
    } else {
      recommendedDir = routeLeg.dir;
    }

    const wayClear = !centerLane.within1m;
    const sceneSummary = targetReached
      ? `${requestedTarget} paas aa gaya — Mill gayaa!`
      : targetSeen && activeTargetBox
      ? `${requestedTarget} dikha (${activeTargetBox.distanceM.toFixed(1)}m) — follow kar raha hoon`
      : avoidanceActive
      ? obstacleAlert
      : nearestObstacleDistM <= 1.6
      ? `Fixed Road (${routeLeg.label}) • Object @ ${nearestObstacleDistM.toFixed(1)}m (>1m, straight OK)`
      : `Fixed Road (${routeLeg.label}) • Way Clear`;

    return {
      wayClear,
      leftBlocked: leftLane.within1m,
      centerBlocked: centerLane.within1m,
      rightBlocked: rightLane.within1m,
      leftDistM: leftLane.distanceM,
      centerDistM: centerLane.distanceM,
      rightDistM: rightLane.distanceM,
      nearestObstacleDistM,
      avoidanceActive,
      avoidanceDir,
      obstacleAlert,
      obstacles,
      targetSeen,
      targetReached,
      targetBox: activeTargetBox,
      routeLeg,
      recommendedDir,
      sceneSummary,
    };
  }
}

export const localVisionNavigator = new LocalVisionNavigatorEngine();
