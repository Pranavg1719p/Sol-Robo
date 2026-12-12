/**
 * Serialized iOS Safari + iOS Home Screen Standalone PWA Safe Camera Manager.
 * Prevents iOS WKWebView / OS hardware contention when switching between
 * Dashboard -> StartupSequence -> StudySentinel -> FunModeModal -> GameModeModal -> CameraViewfinder.
 */

let activeStream: MediaStream | null = null;
let lastReleasedAt = 0;
let lockPromise: Promise<void> = Promise.resolve();
let latestForegroundSeq = 0;

export function isIosStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as any;
  return Boolean(nav.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches);
}

export function formatCameraError(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  const rawMsg = (err as { message?: string })?.message || '';

  if (
    typeof window !== 'undefined' &&
    (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
  ) {
    return 'Camera blocked on HTTP. Open over HTTPS or localhost to enable camera.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission/i.test(rawMsg)) {
    return 'Camera permission denied. Enable camera access in browser settings & tap Retry.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera detected on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera busy in another app or tab. Close other camera apps & tap Retry.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'Selected camera lens unavailable — tap Retry.';
  }
  return rawMsg || 'Could not start camera — tap Retry.';
}

export function releaseCameraStream(stream?: MediaStream | null) {
  const target = stream || activeStream;
  if (target) {
    let stoppedAnyLiveTrack = false;
    try {
      target.getTracks().forEach((t) => {
        try {
          if (t.readyState === 'live') stoppedAnyLiveTrack = true;
          t.stop();
        } catch {
          // Ignore track stop errors
        }
      });
    } catch {
      // Ignore
    }
    if (!stream || stream === activeStream) {
      activeStream = null;
    }
    if (stoppedAnyLiveTrack) {
      lastReleasedAt = Date.now();
    }
  }
}

export async function acquireCameraStream(options: {
  facingMode?: 'user' | 'environment';
  width?: number;
  height?: number;
  priority?: 'foreground' | 'background';
}): Promise<MediaStream> {
  const isBackground = options.priority === 'background';
  const capturedSeqAtCall = isBackground ? latestForegroundSeq : ++latestForegroundSeq;

  const isSuperseded = () => latestForegroundSeq !== capturedSeqAtCall;

  const prevLock = lockPromise;
  let releaseLock!: () => void;
  lockPromise = new Promise<void>((res) => {
    releaseLock = res;
  });

  await prevLock;

  try {
    if (isSuperseded()) {
      throw new Error('Camera request superseded');
    }

    if (typeof window !== 'undefined' && (!navigator.mediaDevices?.getUserMedia)) {
      throw new Error(
        !window.isSecureContext
          ? 'Camera blocked on HTTP. Open over HTTPS or localhost to enable camera.'
          : 'Camera API unavailable in this browser.'
      );
    }

    // Always stop any prior camera session first so iOS Standalone PWA / desktop webcams never deadlock
    if (activeStream) {
      releaseCameraStream(activeStream);
    }

    // Hardware needs a short breather after track.stop() before getUserMedia re-opens
    const minCooldown = isIosStandalonePwa() ? 450 : 280;
    const elapsed = Date.now() - lastReleasedAt;
    if (lastReleasedAt > 0 && elapsed < minCooldown) {
      await new Promise((r) => setTimeout(r, minCooldown - elapsed));
      if (isSuperseded()) {
        throw new Error('Camera request superseded');
      }
    }

    const facingMode = options.facingMode || 'user';
    const w = options.width || 1280;
    const h = options.height || 720;

    // Tiered constraints: ideal resolution -> ideal facingMode -> generic video:true
    const attempts: MediaStreamConstraints[] = [
      { video: { facingMode: { ideal: facingMode }, width: { ideal: w }, height: { ideal: h } }, audio: false },
      { video: { facingMode: { ideal: facingMode } }, audio: false },
      { video: true, audio: false },
    ];

    const tryAcquire = async (constraints: MediaStreamConstraints): Promise<MediaStream> => {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const hasLiveVideo = stream.getVideoTracks().some((t) => t.readyState === 'live');
      if (!hasLiveVideo) {
        releaseCameraStream(stream);
        throw Object.assign(new Error('Camera stream ended immediately'), { name: 'NotReadableError' });
      }
      if (isSuperseded()) {
        releaseCameraStream(stream);
        throw new Error('Camera request superseded');
      }
      activeStream = stream;
      return stream;
    };

    let lastErr: any = null;
    const retryDelays = [320, 550, 750];

    for (let i = 0; i < attempts.length; i++) {
      if (isSuperseded()) {
        throw new Error('Camera request superseded');
      }
      try {
        return await tryAcquire(attempts[i]);
      } catch (err: any) {
        lastErr = err;
        const errName = err?.name || '';
        if (
          errName === 'NotAllowedError' ||
          errName === 'PermissionDeniedError' ||
          errName === 'NotFoundError' ||
          errName === 'DevicesNotFoundError' ||
          err?.message === 'Camera request superseded'
        ) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, retryDelays[i] ?? 500));
      }
    }

    // Last-resort deviceId enumeration fallback (helps on multi-virtual-cam systems or iOS edge cases)
    if (!isSuperseded() && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
        for (const dev of videoInputs) {
          if (isSuperseded()) break;
          try {
            return await tryAcquire({ video: { deviceId: { exact: dev.deviceId } }, audio: false });
          } catch (err) {
            lastErr = err;
          }
        }
      } catch {
        // Ignore enumerateDevices failure
      }
    }

    throw lastErr || new Error('Could not start camera');
  } finally {
    releaseLock();
  }
}

export function attachStreamToVideo(video: HTMLVideoElement | null, stream: MediaStream | null) {
  if (!video || !stream) return;
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('playsinline', 'true');
  video.setAttribute('muted', 'true');
  video.setAttribute('autoplay', 'true');

  if (video.srcObject !== stream) {
    video.srcObject = stream;
  }

  const tryPlay = () => {
    if (video.srcObject !== stream) return;
    if (video.paused) {
      void video.play().catch(() => {});
    }
  };

  video.onloadedmetadata = tryPlay;
  video.oncanplay = tryPlay;
  tryPlay();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(tryPlay);
  }
}
