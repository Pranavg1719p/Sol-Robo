/**
 * Serialized iOS Safari + Desktop + Android PWA Safe Camera Manager.
 * Guarantees synchronous user-gesture getUserMedia() triggering so browser
 * permission popups ALWAYS appear immediately, avoids 0ms hardware driver close/open
 * collisions, detects virtual/IR cameras, and prevents background checks from locking
 * out foreground camera requests.
 */

const PREFERRED_DEVICE_KEY = 'sol_camera_device_id';
const VIRTUAL_CAM_RE = /virtual|obs|snap\s*camera|manycam|droidcam|epoccam|iriun|ndi|infrared|ir\s*camera|hello/i;

let activeStream: MediaStream | null = null;
let lastReleasedAt = 0;
let lockPromise: Promise<void> = Promise.resolve();
let lockInFlight = false;
let latestForegroundSeq = 0;

interface PendingPrewarm {
  facingMode: 'user' | 'environment';
  deviceId: string | null;
  promise: Promise<MediaStream>;
  createdAt: number;
  adopted: boolean;
}
let pendingPrewarm: PendingPrewarm | null = null;

export function isIosStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as { standalone?: boolean };
  return Boolean(nav.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches);
}

export function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isCameraAbortError(err: unknown): boolean {
  const name = (err as { name?: string })?.name || '';
  const msg = (err as { message?: string })?.message || '';
  return name === 'AbortError' || /superseded|aborted/i.test(msg);
}

export function formatCameraError(err: unknown): string {
  const name = (err as { name?: string })?.name || '';
  const rawMsg = (err as { message?: string })?.message || '';

  if (
    typeof window !== 'undefined' &&
    (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
  ) {
    return 'Camera requires HTTPS or localhost. Open the HTTPS site URL to allow camera.';
  }
  if (
    isRunningInIframe() &&
    (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError' || /permission|policy/i.test(rawMsg))
  ) {
    return 'Preview frame blocked camera popup. Open this page in a new browser tab to allow camera.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission/i.test(rawMsg)) {
    return 'Camera permission blocked. Click the camera/lock icon in the address bar, set Camera to Allow, and tap Retry.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No webcam/camera detected on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is busy in another app or tab. Close it & tap Retry.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'Selected camera unavailable — tap Retry.';
  }
  return rawMsg || 'Could not start camera — tap Retry.';
}

export function getPreferredCameraDeviceId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const v = window.localStorage.getItem(PREFERRED_DEVICE_KEY);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export function setPreferredCameraDeviceId(deviceId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (deviceId && deviceId.trim()) {
      window.localStorage.setItem(PREFERRED_DEVICE_KEY, deviceId.trim());
    } else {
      window.localStorage.removeItem(PREFERRED_DEVICE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function sortVideoDevices(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  return [...devices].sort((a, b) => {
    const aVirtual = VIRTUAL_CAM_RE.test(a.label || '') ? 1 : 0;
    const bVirtual = VIRTUAL_CAM_RE.test(b.label || '') ? 1 : 0;
    return aVirtual - bVirtual;
  });
}

export async function listVideoInputDevices(): Promise<MediaDeviceInfo[]> {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const cams = all.filter((d) => d.kind === 'videoinput' && Boolean(d.deviceId));
    return sortVideoDevices(cams);
  } catch {
    return [];
  }
}

export async function cycleCameraDevice(currentStream?: MediaStream | null): Promise<MediaDeviceInfo | null> {
  const cams = await listVideoInputDevices();
  if (cams.length <= 1) return cams[0] || null;

  const activeTrackId =
    currentStream?.getVideoTracks()?.[0]?.getSettings?.()?.deviceId ||
    activeStream?.getVideoTracks()?.[0]?.getSettings?.()?.deviceId ||
    getPreferredCameraDeviceId();

  const currentIdx = activeTrackId ? cams.findIndex((c) => c.deviceId === activeTrackId) : -1;
  const nextCam = cams[(currentIdx + 1) % cams.length];
  setPreferredCameraDeviceId(nextCam.deviceId);
  return nextCam;
}

/**
 * Returns true ONLY when browser explicitly reports camera permission is already 'granted'.
 * Used by background auto-checks so they NEVER silently call getUserMedia() before user gesture.
 */
export async function hasCameraPermissionGranted(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return false;
  }
  try {
    const perms = navigator.permissions;
    if (!perms?.query) return false;
    const status = await perms.query({ name: 'camera' as PermissionName });
    return status.state === 'granted';
  } catch {
    return false;
  }
}

export function detachVideoElement(video: HTMLVideoElement | null) {
  if (!video) return;
  try {
    video.onloadedmetadata = null;
    video.onloadeddata = null;
    video.oncanplay = null;
    video.onplaying = null;
    video.pause();
    video.srcObject = null;
  } catch {
    // Ignore detach errors
  }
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

/**
 * Must be called SYNCHRONOUSLY inside user onClick handlers before React mounts/updates a modal.
 * Fires navigator.mediaDevices.getUserMedia() directly in the click gesture stack so
 * Chrome, Safari, Edge, iOS, and Android ALWAYS show the camera permission popup.
 */
export function prewarmCameraFromClick(
  facingMode: 'user' | 'environment' = 'user',
  forceFresh = false,
  deviceIdOverride?: string | null
): void {
  if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return;
  }

  const hasLiveActive = Boolean(activeStream && activeStream.getVideoTracks().some((t) => t.readyState === 'live'));
  if (!forceFresh && hasLiveActive) {
    return;
  }

  // Never stop a live hardware stream at 0ms and immediately call getUserMedia() —
  // Windows/Linux/iOS camera drivers take 200-350ms to release hardware, causing NotReadableError.
  // Clear pendingPrewarm and let acquireCameraStream() handle clean cooldown switch when a stream is already open.
  if (hasLiveActive) {
    pendingPrewarm = null;
    return;
  }

  // If the prior live stream JUST closed within 250ms, let acquireCameraStream wait cooldown safely
  if (lastReleasedAt > 0 && Date.now() - lastReleasedAt < 250) {
    pendingPrewarm = null;
    return;
  }

  if (
    !forceFresh &&
    pendingPrewarm &&
    !pendingPrewarm.adopted &&
    pendingPrewarm.facingMode === facingMode &&
    Date.now() - pendingPrewarm.createdAt < 4000
  ) {
    return;
  }

  const prefId = deviceIdOverride !== undefined ? deviceIdOverride : getPreferredCameraDeviceId();

  try {
    const constraints: MediaStreamConstraints = prefId
      ? { video: { deviceId: { exact: prefId } }, audio: false }
      : facingMode === 'environment'
      ? { video: { facingMode: { ideal: 'environment' } }, audio: false }
      : { video: true, audio: false };

    const promise = navigator.mediaDevices.getUserMedia(constraints).catch((err) => {
      const errName = (err as { name?: string })?.name || '';
      if (
        (prefId || facingMode === 'environment') &&
        (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError' || errName === 'NotFoundError')
      ) {
        if (prefId && !deviceIdOverride) {
          setPreferredCameraDeviceId(null);
        }
        return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      throw err;
    });

    const entry: PendingPrewarm = {
      facingMode,
      deviceId: prefId,
      promise,
      createdAt: Date.now(),
      adopted: false,
    };
    pendingPrewarm = entry;

    // Clean up orphaned prewarm stream only if no component adopted it after resolution
    void promise
      .then((stream) => {
        setTimeout(() => {
          if (!entry.adopted && stream !== activeStream) {
            releaseCameraStream(stream);
          }
          if (pendingPrewarm === entry) {
            pendingPrewarm = null;
          }
        }, 6000);
      })
      .catch(() => {
        if (pendingPrewarm === entry) {
          pendingPrewarm = null;
        }
      });
  } catch {
    pendingPrewarm = null;
  }
}

function makeAbortError(): Error {
  return Object.assign(new Error('Camera request superseded'), { name: 'AbortError' });
}

export async function acquireCameraStream(options: {
  facingMode?: 'user' | 'environment';
  deviceId?: string | null;
  usePreferredDevice?: boolean;
  width?: number;
  height?: number;
  priority?: 'foreground' | 'background';
}): Promise<MediaStream> {
  const isBackground = options.priority === 'background';
  const facingMode = options.facingMode || 'user';

  if (typeof window !== 'undefined' && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
    throw new Error(
      !window.isSecureContext
        ? 'Camera requires HTTPS or localhost. Open the HTTPS site URL to allow camera.'
        : 'Camera API unavailable in this browser.'
    );
  }

  // Never let silent background checks trigger or block the browser's permission prompt
  if (isBackground) {
    const granted = await hasCameraPermissionGranted();
    if (!granted) {
      throw makeAbortError();
    }
  }

  const capturedSeqAtCall = isBackground ? latestForegroundSeq : ++latestForegroundSeq;
  const isSuperseded = () => latestForegroundSeq !== capturedSeqAtCall;

  // Adopt pre-warmed stream started synchronously on the user's button click (popup already fired in gesture!)
  if (!isBackground && pendingPrewarm && Date.now() - pendingPrewarm.createdAt < 30000) {
    const entry = pendingPrewarm;
    entry.adopted = true;
    pendingPrewarm = null;
    try {
      const prewarmedStream = await entry.promise;
      if (isSuperseded()) {
        releaseCameraStream(prewarmedStream);
        throw makeAbortError();
      }
      if (prewarmedStream.getVideoTracks().some((t) => t.readyState === 'live')) {
        if (activeStream && activeStream !== prewarmedStream) {
          releaseCameraStream(activeStream);
        }
        activeStream = prewarmedStream;
        const devId = prewarmedStream.getVideoTracks()[0]?.getSettings?.()?.deviceId;
        if (devId && options.usePreferredDevice !== false) {
          setPreferredCameraDeviceId(devId);
        }
        return prewarmedStream;
      }
    } catch (err) {
      if (isCameraAbortError(err)) throw err;
      const name = (err as { name?: string })?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        throw err;
      }
      // Otherwise fall through to normal acquisition attempts
    }
  }

  const prevLock = lockPromise;
  const shouldAwaitPrevLock = lockInFlight;
  let releaseLock!: () => void;
  lockInFlight = true;
  lockPromise = new Promise<void>((res) => {
    releaseLock = res;
  });

  // Only yield if another getUserMedia lock is actively running — preserves Safari user-gesture context when idle
  if (shouldAwaitPrevLock) {
    await Promise.race([
      prevLock,
      new Promise<void>((r) => setTimeout(r, 2500)),
    ]);
  }

  try {
    if (isSuperseded()) {
      throw makeAbortError();
    }

    if (activeStream) {
      releaseCameraStream(activeStream);
    }

    const minCooldown = isIosStandalonePwa() ? 450 : 320;
    const elapsed = Date.now() - lastReleasedAt;
    if (lastReleasedAt > 0 && elapsed < minCooldown) {
      await new Promise((r) => setTimeout(r, minCooldown - elapsed));
      if (isSuperseded()) {
        throw makeAbortError();
      }
    }

    const w = options.width || 1280;
    const h = options.height || 720;
    const chosenDeviceId =
      options.deviceId !== undefined
        ? options.deviceId
        : options.usePreferredDevice !== false
        ? getPreferredCameraDeviceId()
        : null;

    const attempts: MediaStreamConstraints[] = [];
    if (chosenDeviceId) {
      attempts.push(
        { video: { deviceId: { exact: chosenDeviceId }, width: { ideal: w }, height: { ideal: h } }, audio: false },
        { video: { deviceId: { exact: chosenDeviceId } }, audio: false }
      );
    }

    if (facingMode === 'environment') {
      attempts.push(
        { video: { facingMode: { ideal: 'environment' }, width: { ideal: w }, height: { ideal: h } }, audio: false },
        { video: { facingMode: { ideal: 'environment' } }, audio: false },
        { video: true, audio: false }
      );
    } else {
      attempts.push(
        { video: { facingMode: { ideal: 'user' }, width: { ideal: w }, height: { ideal: h } }, audio: false },
        { video: true, audio: false }
      );
    }

    const tryAcquire = async (constraints: MediaStreamConstraints): Promise<MediaStream> => {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const videoTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
      if (!videoTrack) {
        releaseCameraStream(stream);
        throw Object.assign(new Error('Camera stream ended immediately'), { name: 'NotReadableError' });
      }
      videoTrack.enabled = true;
      if (isSuperseded()) {
        releaseCameraStream(stream);
        throw makeAbortError();
      }
      activeStream = stream;
      return stream;
    };

    let lastErr: unknown = null;
    const retryDelays = [320, 500, 650, 650];

    for (let i = 0; i < attempts.length; i++) {
      if (isSuperseded()) {
        throw makeAbortError();
      }
      try {
        return await tryAcquire(attempts[i]);
      } catch (err: unknown) {
        lastErr = err;
        const errName = (err as { name?: string })?.name || '';
        if (
          errName === 'NotAllowedError' ||
          errName === 'PermissionDeniedError' ||
          errName === 'SecurityError' ||
          errName === 'NotFoundError' ||
          errName === 'DevicesNotFoundError' ||
          isCameraAbortError(err)
        ) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, retryDelays[i] ?? 450));
      }
    }

    if (!isSuperseded() && navigator.mediaDevices && 'enumerateDevices' in navigator.mediaDevices) {
      try {
        const videoInputs = await listVideoInputDevices();
        for (const dev of videoInputs) {
          if (isSuperseded()) break;
          try {
            const st = await tryAcquire({ video: { deviceId: { exact: dev.deviceId } }, audio: false });
            setPreferredCameraDeviceId(dev.deviceId);
            return st;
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
    lockInFlight = false;
    releaseLock();
  }
}

export function attachStreamToVideo(
  video: HTMLVideoElement | null,
  stream: MediaStream | null,
  opts?: {
    onFrameReady?: () => void;
    onTrackEnded?: () => void;
  }
) {
  if (!video || !stream) return;
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('playsinline', 'true');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('muted', 'true');
  video.setAttribute('autoplay', 'true');

  if (video.srcObject !== stream) {
    video.srcObject = stream;
  }

  let notifiedReady = false;
  const checkReady = () => {
    if (video.srcObject !== stream) return;
    if (video.readyState >= 2 && video.videoWidth > 0 && !notifiedReady) {
      notifiedReady = true;
      opts?.onFrameReady?.();
    }
  };

  const tryPlay = () => {
    if (video.srcObject !== stream) return;
    if (video.paused || video.readyState >= 2) {
      void video.play().then(checkReady).catch(() => {});
    } else {
      checkReady();
    }
  };

  video.onloadedmetadata = tryPlay;
  video.onloadeddata = tryPlay;
  video.oncanplay = tryPlay;
  video.onplaying = checkReady;

  const vTrack = stream.getVideoTracks()[0];
  if (vTrack && opts?.onTrackEnded) {
    vTrack.addEventListener('ended', opts.onTrackEnded, { once: true });
  }

  tryPlay();
  setTimeout(tryPlay, 140);
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(tryPlay);
  }
}
