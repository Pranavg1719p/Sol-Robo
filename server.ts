import express, { type Request, type Response } from 'express';
import http from 'http';
import https from 'https';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import selfsigned from 'selfsigned';
import { WebSocketServer, WebSocket } from 'ws';
import { laptopStateStore } from './server/stateStore.ts';
import { laptopSentinelProcessor } from './server/sentinelProcessor.ts';
import { hardwareBridge } from './server/hardwareBridge.ts';
import { publicTunnelManager } from './server/publicTunnel.ts';
import { solMdnsResponder } from './server/mdnsResponder.ts';
import { createRateLimiter, sanitizeUserPrompt, securityHeadersMiddleware } from './server/cryptoVault.ts';
import {
  analyzeLivePathAndTarget,
  detectHandRps,
  extractActionAndCleanText,
  generateChatResponse,
  generateSavageRoastReply,
  generateVoiceAudioUnderstanding,
  getProvidersStatus,
  inspectCamPhotoWithIdentity,
  isAnyAiConfigured,
  observeSurroundingsForChill,
  refreshKeyPools,
  scanObstaclesFromSinglePhoto,
  streamChatResponse,
} from './server/aiRouter.ts';
import { generateBuntySpeech, type VoiceTtsStyle } from './server/buntyVoice.ts';
import { buildEsp32CamIno, buildEsp32MotorIno, buildWindowsFlashBat } from './server/hardwareFirmware.ts';

dotenv.config();
refreshKeyPools();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, 'data');
const CERT_FILE = path.join(DATA_DIR, 'dev-cert.json');

const app = express();
const resolvedPortRaw =
  process.env.SOL_PORT ||
  (process.env.NODE_ENV === 'production' && !process.env.NGINX_PORT && process.env.PORT
    ? process.env.PORT
    : process.env.DEFAULT_APP_PORT) ||
  '3000';
const PORT = parseInt(resolvedPortRaw, 10) || 3000;
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '3443', 10) || 3443;

app.disable('x-powered-by');
app.use(securityHeadersMiddleware);
app.use((req: Request, res: Response, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Expose-Headers', 'X-TTS-Provider, X-Frame-Timestamp, X-Cam-Source');
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
});
app.use(express.json({ limit: '16mb' }));

const aiRateLimiter = createRateLimiter(90, 60 * 1000);

// Discover local Wi-Fi / LAN IPv4 addresses on the Laptop
function getLocalLanIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name];
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.')) {
        ips.push(iface.address);
      }
    }
  }
  return ips.sort((a, b) => {
    const score = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
    return score(a) - score(b);
  });
}

// Generate or load cached SHA-256 self-signed TLS certificate for iPhone LAN HTTPS
async function getOrCreateLocalCert(): Promise<{ key: string; cert: string }> {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const ips = getLocalLanIps();
  const primaryIp = ips[0] || 'localhost';

  if (fs.existsSync(CERT_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(CERT_FILE, 'utf-8'));
      const sameIps = JSON.stringify(cached.ips || []) === JSON.stringify(ips);
      if (cached.certVersion === 3 && sameIps && cached.private && cached.cert) {
        return { key: cached.private, cert: cached.cert };
      }
    } catch {
      // Regenerate below
    }
  }

  const altNames: any[] = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...ips.map((ip) => ({ type: 7, ip })),
  ];

  const generateFn = (selfsigned as any).generate || (selfsigned as any).default?.generate;
  const pems = await generateFn([{ name: 'commonName', value: primaryIp }, { name: 'organizationName', value: 'SOL Laptop Server' }], {
    days: 365,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, keyCertSign: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });

  fs.writeFileSync(
    CERT_FILE,
    JSON.stringify({ certVersion: 3, ips, private: pems.private, cert: pems.cert }, null, 2)
  );
  return { key: pems.private, cert: pems.cert };
}

// API Status & Configuration endpoint
app.get('/api/status', (_req: Request, res: Response) => {
  const providers = getProvidersStatus();
  res.json({
    configured: isAnyAiConfigured(),
    providers,
    defaultModel: 'gemini-4-hydrogen',
    sentinelModelReady: laptopSentinelProcessor.getSnapshot().modelReady,
    supportedModels: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen (Fast Multimodal, Recommended)' },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite (Sub-Second Vision & Voice)' },
    ],
  });
});

// Network info for connecting Vercel UI, iPhone & 2nd Android Phone (Same Wi-Fi OR Any Network!)
app.get('/api/network-info', (req: Request, res: Response) => {
  const ips = getLocalLanIps();
  const primaryIp = ips[0] || 'localhost';
  const tunnel = publicTunnelManager.getState();

  const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const isCloudOrTunnelHost =
    forwardedHost !== '' &&
    !forwardedHost.startsWith('localhost') &&
    !forwardedHost.startsWith('127.0.0.1') &&
    !/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(forwardedHost);

  const cloudBaseUrl = isCloudOrTunnelHost ? `${forwardedProto === 'http' ? 'https' : forwardedProto}://${forwardedHost}` : null;
  const activePublicUrl = tunnel.publicUrl || cloudBaseUrl;
  const providers = getProvidersStatus();

  res.json({
    platform: process.platform === 'win32' ? 'Windows' : process.platform === 'linux' ? 'Linux' : process.platform,
    hostname: os.hostname(),
    mdnsHost: 'sol-robot.local',
    ips,
    httpPort: PORT,
    httpsPort: HTTPS_PORT,
    iphoneUrlHttps: `https://${primaryIp}:${HTTPS_PORT}`,
    iphoneUrlHttp: `http://${primaryIp}:${PORT}`,
    controllerUrlHttp: `http://${primaryIp}:${PORT}/?mode=controller`,
    controllerUrlHttps: `https://${primaryIp}:${HTTPS_PORT}/?mode=controller`,
    hardwareWsUrl: `ws://${primaryIp}:${PORT}/ws/hardware`,
    laptopMonitorUrl: `http://localhost:${PORT}/?mode=laptop`,
    publicUrl: activePublicUrl,
    publicIphoneUrl: activePublicUrl,
    publicControllerUrl: activePublicUrl ? `${activePublicUrl}/?mode=controller` : null,
    publicHardwareWsUrl: activePublicUrl ? `${activePublicUrl.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}/ws/hardware` : null,
    isCloudHosted: Boolean(cloudBaseUrl && !tunnel.publicUrl),
    esp32Online: (() => {
      const hw = hardwareBridge.getStatus();
      return Boolean(hw.esp32HttpOnline || hw.connectedHardwareClients > 0);
    })(),
    geminiConfigured: providers.gemini,
    tunnel,
  });
});

// Any-Network Public Tunnel Endpoints (no same hotspot required!)
app.get('/api/tunnel/status', (_req: Request, res: Response) => {
  res.json(publicTunnelManager.getState());
});

app.post('/api/tunnel/start', async (req: Request, res: Response) => {
  const provider = req.body?.provider;
  const state = await publicTunnelManager.start(PORT, provider);
  broadcastMonitorState();
  res.json(state);
});

app.post('/api/tunnel/stop', (_req: Request, res: Response) => {
  const state = publicTunnelManager.stop();
  broadcastMonitorState();
  res.json(state);
});

app.get('/api/tunnel/config', (_req: Request, res: Response) => {
  res.json({
    config: laptopStateStore.getTunnelConfig(),
    effective: publicTunnelManager.getEffectiveConfig(),
    tunnel: publicTunnelManager.getState(),
  });
});

app.post('/api/tunnel/config', async (req: Request, res: Response) => {
  const { ngrokDomain = '', ngrokAuthToken = '', cloudflareToken = '', customFixedUrl = '', startNow = true } =
    req.body || {};
  const saved = laptopStateStore.setTunnelConfig({
    ngrokDomain: String(ngrokDomain || ''),
    ngrokAuthToken: String(ngrokAuthToken || ''),
    cloudflareToken: String(cloudflareToken || ''),
    customFixedUrl: String(customFixedUrl || ''),
  });

  let tunnel = publicTunnelManager.getState();
  if (startNow) {
    tunnel = await publicTunnelManager.restartWithNewConfig(PORT);
  }
  broadcastMonitorState();
  res.json({ ok: true, config: saved, tunnel });
});

// Downloadable local certificate profile for iPhone Safari -> Home Screen PWA HTTPS trust
app.get('/api/sol-cert.cer', async (_req: Request, res: Response) => {
  try {
    const { cert } = await getOrCreateLocalCert();
    res.setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.setHeader('Content-Disposition', 'attachment; filename="sol-laptop-server.cer"');
    res.send(cert);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Certificate unavailable' });
  }
});

// Laptop-persisted state endpoints (Tasks, Reminder, Upcoming, Model, Productive Seconds, Face ID)
app.get('/api/state', (_req: Request, res: Response) => {
  res.json({
    ...laptopStateStore.getPublicState(),
    todayProductiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
  });
});

app.put('/api/state', (req: Request, res: Response) => {
  const { tasks, reminder, upcomingTask, selectedModel, ownerName } = req.body || {};
  const partial: any = {};
  if (Array.isArray(tasks)) {
    partial.tasks = tasks
      .slice(0, 100)
      .filter((t: any) => t && typeof t === 'object' && typeof t.title === 'string')
      .map((t: any) => ({
        id: String(t.id || Date.now()).slice(0, 64),
        title: sanitizeUserPrompt(t.title, 160),
        completed: Boolean(t.completed),
        createdAt: Number.isFinite(Number(t.createdAt)) ? Number(t.createdAt) : Date.now(),
      }))
      .filter((t: any) => t.title.length > 0);
  }
  if (typeof reminder === 'string') {
    partial.reminder = sanitizeUserPrompt(reminder, 240);
  }
  if (upcomingTask && typeof upcomingTask === 'object') {
    partial.upcomingTask = {
      title: sanitizeUserPrompt(upcomingTask.title, 160) || 'Study Session',
      time: sanitizeUserPrompt(upcomingTask.time, 40) || '8:00 PM',
      dateLabel: sanitizeUserPrompt(upcomingTask.dateLabel, 40) || 'Today',
    };
  }
  if (typeof selectedModel === 'string' && selectedModel.trim().length <= 80) {
    partial.selectedModel = selectedModel.trim();
  }
  if (typeof ownerName === 'string' && ownerName.trim()) {
    const cleanOwner = ownerName.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 40);
    if (cleanOwner) partial.ownerName = cleanOwner;
  }

  laptopStateStore.updateState(partial);
  broadcastMonitorState();
  res.json({
    ...laptopStateStore.getPublicState(),
    todayProductiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
  });
});

// HTTP fallback endpoint for iPhone Sentinel camera frame processing on Laptop
app.post('/api/sentinel/frame', async (req: Request, res: Response) => {
  try {
    const { imageBase64 } = req.body || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Missing imageBase64' });
    }
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(clean, 'base64');
    const result = await laptopSentinelProcessor.processJpegFrame(buffer);
    broadcastSentinelResult(result);
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Frame processing failed' });
  }
});

app.post('/api/sentinel/alert', (req: Request, res: Response) => {
  const { active } = req.body || {};
  const result = laptopSentinelProcessor.setManualAlert(Boolean(active));
  broadcastSentinelResult(result);
  res.json(result);
});

app.get('/api/sentinel/snapshot', (_req: Request, res: Response) => {
  res.json(laptopSentinelProcessor.getSnapshot());
});

// Face Recognition Enrollment (stores 128-d descriptor on Laptop Server)
app.post('/api/sentinel/enroll', async (req: Request, res: Response) => {
  try {
    const { name = 'Pranav', imageBase64 } = req.body || {};
    let customBuffer: Buffer | undefined;
    if (typeof imageBase64 === 'string' && imageBase64.length > 0) {
      const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      customBuffer = Buffer.from(clean, 'base64');
    }
    const result = await laptopSentinelProcessor.enrollFaceFromBuffer(String(name || 'Pranav'), customBuffer);
    broadcastSentinelResult(result.snapshot);
    broadcastMonitorState();
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, message: err?.message || 'Face enrollment failed' });
  }
});

app.delete('/api/sentinel/enroll', (_req: Request, res: Response) => {
  laptopStateStore.clearEnrolledFaces();
  const snap = laptopSentinelProcessor.getSnapshot();
  broadcastSentinelResult(snap);
  broadcastMonitorState();
  res.json({ ok: true, enrolledCount: 0, snapshot: snap });
});

// Folder-based Face Recognition APIs (/faces/<PersonName>/)
app.get('/api/sentinel/faces', (_req: Request, res: Response) => {
  const snap = laptopSentinelProcessor.getSnapshot();
  res.json({
    facesDir: laptopSentinelProcessor.getFacesDir(),
    people: laptopSentinelProcessor.getFolderSummary(),
    totalSamples: snap.enrolledCount,
    ownerName: snap.ownerName,
  });
});

app.post('/api/sentinel/faces/sync', async (_req: Request, res: Response) => {
  try {
    const sync = await laptopSentinelProcessor.syncFacesFolder();
    const snap = laptopSentinelProcessor.getSnapshot();
    broadcastSentinelResult(snap);
    broadcastMonitorState();
    res.json({ ...sync, snapshot: snap });
  } catch (err: any) {
    res.status(500).json({ ok: false, message: err?.message || 'Could not scan faces folder' });
  }
});

app.post('/api/sentinel/faces/upload', async (req: Request, res: Response) => {
  try {
    const { personName = 'Pranav', imageBase64 = '' } = req.body || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ ok: false, message: 'Missing imageBase64' });
    }
    const isPng = imageBase64.startsWith('data:image/png');
    const clean = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(clean, 'base64');
    const result = await laptopSentinelProcessor.saveUploadedFacePhoto(
      String(personName || 'Pranav'),
      buf,
      isPng ? 'png' : 'jpg'
    );
    const snap = laptopSentinelProcessor.getSnapshot();
    broadcastSentinelResult(snap);
    broadcastMonitorState();
    return res.json({ ...result, snapshot: snap });
  } catch (err: any) {
    return res.status(500).json({ ok: false, message: err?.message || 'Upload failed' });
  }
});

app.delete('/api/sentinel/faces/:name', (req: Request, res: Response) => {
  const rawParam = req.params?.name;
  const targetName = Array.isArray(rawParam) ? rawParam[0] : rawParam || '';
  const result = laptopSentinelProcessor.deleteFolderPerson(decodeURIComponent(targetName));
  const snap = laptopSentinelProcessor.getSnapshot();
  broadcastSentinelResult(snap);
  broadcastMonitorState();
  res.json({ ...result, snapshot: snap });
});

// Latest incoming iPhone camera frame for the Laptop Server Monitor UI
app.get('/api/sentinel/latest-frame', (_req: Request, res: Response) => {
  const { buffer, timestamp } = laptopSentinelProcessor.getLatestFrame();
  if (!buffer) {
    return res.status(204).end();
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Timestamp', String(timestamp));
  return res.send(buffer);
});

// Silent boot / background dashboard face identification
app.post('/api/sentinel/silent-identify', async (req: Request, res: Response) => {
  try {
    const { imageBase64 } = req.body || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.json({ recognized: false, ownerName: laptopStateStore.getState().ownerName || 'Pranav', faceDetected: false });
    }
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(clean, 'base64');
    const result = await laptopSentinelProcessor.identifyFaceSilently(buffer);
    return res.json(result);
  } catch {
    return res.json({ recognized: false, ownerName: laptopStateStore.getState().ownerName || 'Pranav', faceDetected: false });
  }
});

// Meditation eye-open detector (checks Eye Aspect Ratio using face-api landmarks)
app.post('/api/sentinel/meditation-eye-check', async (req: Request, res: Response) => {
  try {
    const { imageBase64 } = req.body || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.json({ faceDetected: false, eyesOpen: false, ear: 0 });
    }
    const clean = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(clean, 'base64');
    const result = await laptopSentinelProcessor.analyzeMeditationEyes(buffer);
    return res.json(result);
  } catch {
    return res.json({ faceDetected: false, eyesOpen: false, ear: 0 });
  }
});

// Synchronized Chest State & Master Controller APIs
app.get('/api/chest/state', (_req: Request, res: Response) => {
  res.json(hardwareBridge.getChestState());
});

app.post('/api/chest/state', (req: Request, res: Response) => {
  const updated = hardwareBridge.updateChestState(req.body || {});
  broadcastChestState();
  broadcastHardwareState();
  res.json(updated);
});

app.post('/api/chest/command', (req: Request, res: Response) => {
  const command = req.body || {};
  broadcastChestCommand(command);
  res.json({ ok: true, state: hardwareBridge.getChestState() });
});

// ESP32-CAM Robot Vision Stream & Autonomous Object Detection (ESP32-CAM primary!)
let latestRobotCamBuffer: Buffer | null = null;
let latestRobotCamTs = 0;

function broadcastRobotCamBuffer(buffer: Buffer) {
  latestRobotCamBuffer = buffer;
  latestRobotCamTs = Date.now();
  controllerClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(buffer);
    }
  });
  robotViewerClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(buffer);
    }
  });
}

async function fetchSnapshotFromConfiguredEsp32Cam(): Promise<Buffer | null> {
  const camUrl = hardwareBridge.getEsp32CamUrl();
  if (!camUrl) return null;
  try {
    const resp = await fetch(camUrl, { signal: AbortSignal.timeout(1200) });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length > 256) {
      broadcastRobotCamBuffer(buf);
      return buf;
    }
  } catch {
    // Ignore transient camera poll timeout
  }
  return null;
}

// Direct JPEG frame ingestion from ESP32-CAM (raw image/jpeg OR JSON imageBase64)
app.post(
  '/api/robot/cam-frame',
  express.raw({ type: ['image/jpeg', 'image/jpg', 'application/octet-stream'], limit: '2mb' }),
  (req: Request, res: Response) => {
    try {
      let buf: Buffer | null = null;
      if (Buffer.isBuffer(req.body) && req.body.length > 256) {
        buf = req.body;
      } else if (req.body && typeof req.body.imageBase64 === 'string') {
        const clean = req.body.imageBase64.replace(/^data:image\/\w+;base64,/, '');
        const decoded = Buffer.from(clean, 'base64');
        if (decoded.length > 256) buf = decoded;
      }

      if (!buf) {
        return res.status(400).json({ ok: false, message: 'Empty camera frame' });
      }

      broadcastRobotCamBuffer(buf);
      return res.status(200).json({ ok: true, bytes: buf.length, timestamp: latestRobotCamTs });
    } catch {
      return res.status(400).json({ ok: false });
    }
  }
);

app.get('/api/robot/cam-status', (_req: Request, res: Response) => {
  const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : null;
  const isLive = ageMs !== null && ageMs < 4500;
  res.json({
    esp32CamOnline: isLive || robotCamClients.size > 0,
    lastFrameAgeMs: ageMs,
    frameTimestamp: latestRobotCamTs,
    esp32CamUrl: hardwareBridge.getEsp32CamUrl(),
    controllerClients: controllerClients.size,
    hardwareClients: hardwareBridge.getStatus().connectedHardwareClients,
  });
});

app.get('/api/robot/live-frame', async (_req: Request, res: Response) => {
  let buf = latestRobotCamBuffer;
  const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : Infinity;
  if ((!buf || ageMs > 2000) && hardwareBridge.getEsp32CamUrl()) {
    buf = (await fetchSnapshotFromConfiguredEsp32Cam()) || buf;
  }
  if (!buf) {
    return res.status(204).end();
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Cam-Source', 'esp32-cam');
  res.setHeader('X-Frame-Timestamp', String(latestRobotCamTs || Date.now()));
  return res.send(buf);
});

app.get('/api/hardware/status', (_req: Request, res: Response) => {
  const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : null;
  res.json({
    ...hardwareBridge.getStatus(),
    controllerClients: controllerClients.size,
    robotCamClients: robotCamClients.size,
    esp32CamOnline: (ageMs !== null && ageMs < 4500) || robotCamClients.size > 0,
  });
});

app.post('/api/hardware/config', (req: Request, res: Response) => {
  const { esp32WebhookUrl, esp32CamUrl } = req.body || {};
  if (typeof esp32WebhookUrl === 'string' && !hardwareBridge.setEsp32WebhookUrl(esp32WebhookUrl)) {
    return res.status(400).json({ error: 'Invalid ESP32 webhook URL. Only LAN/external http(s) URLs are allowed.' });
  }
  if (typeof esp32CamUrl === 'string' && !hardwareBridge.setEsp32CamUrl(esp32CamUrl)) {
    return res.status(400).json({ error: 'Invalid ESP32 camera URL. Only LAN/external http(s) URLs are allowed.' });
  }
  broadcastHardwareState();
  return res.json(hardwareBridge.getStatus());
});

app.post('/api/hardware/command', (req: Request, res: Response) => {
  const cmd = hardwareBridge.updateCommand(req.body || {});
  broadcastHardwareState();
  res.json(cmd);
});

let lastBroadcastHttpOnline = false;
setInterval(() => {
  const nowOnline = hardwareBridge.isHttpOnline();
  if (lastBroadcastHttpOnline && !nowOnline) {
    lastBroadcastHttpOnline = false;
    broadcastHardwareState();
    broadcastMonitorState();
  } else if (nowOnline) {
    lastBroadcastHttpOnline = true;
  }
}, 2500);

// Ultra-fast HTTP poll endpoint for ESP32 DevKit Motor + Neck Servos + 0.9" OLED Controller
app.get('/api/hardware/esp32-poll', (req: Request, res: Response) => {
  const ip = typeof req.query.ip === 'string' ? req.query.ip : '';
  const rssi = req.query.rssi ? parseInt(String(req.query.rssi), 10) : 0;

  const { transitionedOnline } = hardwareBridge.markHttpPoll(ip, rssi);
  lastBroadcastHttpOnline = true;

  if (transitionedOnline) {
    broadcastHardwareState();
    broadcastMonitorState();
  }

  const cmd = hardwareBridge.getCommand();
  const hasActiveUi = iphoneClients.size + controllerClients.size + robotViewerClients.size > 0;
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    left: cmd.leftMotor,
    right: cmd.rightMotor,
    laser: cmd.laser ? 1 : 0,
    dir: cmd.dir,
    pan: cmd.pan,
    tilt: cmd.tilt,
    eye: cmd.eyeAnim,
    lookX: cmd.lookX,
    lookY: cmd.lookY,
    raghav: cmd.raghavMode ? 1 : 0,
    phaseMs: cmd.raghavPhaseMs || 0,
    speedPct: Math.round((cmd.speedScale || 0.8) * 100),
    ui: hasActiveUi ? 1 : 0,
  });
});

const ALLOWED_EYE_ANIMS = new Set([
  'idle',
  'study',
  'alert',
  'wall',
  'dance',
  'win',
  'sad',
  'wink',
  'meditate',
  'rps',
  'rps_rock',
  'rps_paper',
  'rps_scissors',
  'tictactoe',
  'control',
  'confused',
]);

// Update 0.96" OLED single-eye animation & gaze from Study Mode / Meditation / Dance / Games
app.post('/api/game/eye', (req: Request, res: Response) => {
  const { eyeAnim, lookX = 0, lookY = 0 } = req.body || {};
  const cleanAnim = typeof eyeAnim === 'string' ? eyeAnim.trim() : '';
  if (cleanAnim && ALLOWED_EYE_ANIMS.has(cleanAnim)) {
    const cmd = hardwareBridge.updateCommand({
      eyeAnim: cleanAnim as any,
      lookX: Number.isFinite(Number(lookX)) ? Number(lookX) : 0,
      lookY: Number.isFinite(Number(lookY)) ? Number(lookY) : 0,
    });
    broadcastHardwareState();
    return res.json({ ok: true, command: cmd });
  }
  return res.status(400).json({ ok: false, error: 'Unsupported OLED mode' });
});

// 4-Second ESP32-CAM Long-Route & Obstacle Scanner (uses actual ESP32-CAM stream/snapshot strictly)
app.post('/api/game/scan-path-photo', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const { imageBase64, requestedTarget, strictEsp32 = true } = req.body || {};
    let cleanBase64 = '';
    let camSource: 'esp32-cam' | 'uploaded' | 'none' = 'none';

    if (!strictEsp32 && typeof imageBase64 === 'string' && imageBase64.length > 100) {
      cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      camSource = 'uploaded';
    } else {
      const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : Infinity;
      if ((!latestRobotCamBuffer || ageMs > 4200) && hardwareBridge.getEsp32CamUrl()) {
        await fetchSnapshotFromConfiguredEsp32Cam();
      }
      if (latestRobotCamBuffer && Date.now() - latestRobotCamTs < 6500) {
        cleanBase64 = latestRobotCamBuffer.toString('base64');
        camSource = 'esp32-cam';
      }
    }

    if (!cleanBase64) {
      return res.json({
        ok: false,
        camOnline: false,
        camSource: 'none',
        scan: {
          sceneSummary: 'Phone camera initializing — obstacle scan ready.',
          longRouteStraight: true,
          routeAlert: '',
          recommendedTurn: 'FORWARD',
          targetFound: false,
          obstacles: [],
        },
        sceneSummary: 'Phone camera initializing — obstacle scan ready.',
        longRouteStraight: true,
        routeAlert: '',
        recommendedTurn: 'FORWARD',
        targetFound: false,
        obstacles: [],
      });
    }

    const analysis = await scanObstaclesFromSinglePhoto({
      imageBase64: cleanBase64,
      requestedTarget: typeof requestedTarget === 'string' ? requestedTarget : undefined,
    });

    const dataUrl = `data:image/jpeg;base64,${cleanBase64}`;
    return res.json({
      ok: true,
      camOnline: true,
      camSource,
      photoDataUrl: dataUrl,
      snapshotDataUrl: dataUrl,
      scan: analysis,
      ...analysis,
    });
  } catch (err: any) {
    return res.json({
      ok: false,
      camOnline: false,
      camSource: 'none',
      scan: {
        sceneSummary: 'Phone cam 4s scan retry ho raha hai — live avoidance active hai.',
        longRouteStraight: true,
        routeAlert: '',
        recommendedTurn: 'FORWARD',
        targetFound: false,
        obstacles: [],
      },
      sceneSummary: 'Phone cam 4s scan retry ho raha hai — live avoidance active hai.',
      longRouteStraight: true,
      routeAlert: '',
      recommendedTurn: 'FORWARD',
      targetFound: false,
      obstacles: [],
      error: err?.message,
    });
  }
});

// Fast Calibrated Camera Hand Detection for Rock-Paper-Scissors
app.post('/api/game/rps-detect', aiRateLimiter, async (req: Request, res: Response) => {
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64 : '';
  if (imageBase64.length < 100) {
    return res.status(400).json({ gesture: 'unknown', confidence: 0 });
  }
  const result = await detectHandRps({ imageBase64 });
  return res.json(result);
});

function sanitizeFirmwareHost(raw: string): string {
  let clean = raw.trim();
  clean = clean.replace(/^(https?:\/\/|wss?:\/\/)+/i, '');
  clean = clean.split('/')[0] || '';
  clean = clean.split(':')[0] || '';
  return clean.trim();
}

function extractFirmwareOptsFromQuery(req: Request) {
  const hdrHost = typeof req.headers.host === 'string' ? req.headers.host.split(':')[0].trim() : '';
  const isCloudRun = hdrHost.endsWith('.run.app');
  const ips = getLocalLanIps();
  const defaultHost = isCloudRun ? hdrHost : ips[0] || 'sol-robot.local';
  const ssid = typeof req.query.ssid === 'string' && req.query.ssid.trim() ? req.query.ssid.trim() : undefined;
  const password = typeof req.query.pass === 'string' ? req.query.pass : undefined;
  const rawQueryHost = typeof req.query.host === 'string' ? req.query.host.trim() : '';
  const rawHost = rawQueryHost ? sanitizeFirmwareHost(rawQueryHost) : '';
  const host = rawHost || defaultHost;
  const looksLikeTlsHost =
    /^(https:\/\/|wss:\/\/)/i.test(rawQueryHost) ||
    host.endsWith('.run.app') ||
    host.endsWith('.trycloudflare.com') ||
    host.endsWith('.ngrok-free.app');
  const useTls =
    req.query.wss !== undefined || req.query.tls !== undefined
      ? req.query.wss === '1' || req.query.tls === '1' || req.query.wss === 'true'
      : looksLikeTlsHost;
  const port = req.query.port ? parseInt(String(req.query.port), 10) : useTls ? 443 : PORT;
  return { ssid, password, host, port, useTls };
}

app.get('/api/hardware/firmware', (req: Request, res: Response) => {
  const board = String(req.query.board || 'esp32').toLowerCase();
  const opts = extractFirmwareOptsFromQuery(req);
  const isCam = board === 'cam' || board === 'esp32cam' || board === 'esp32-cam';
  const code = isCam ? buildEsp32CamIno(opts) : buildEsp32MotorIno(opts);
  const filename = isCam ? 'sol_esp32_cam.ino' : 'sol_robot_esp32.ino';
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(code);
});

app.get('/api/hardware/firmware-cam', (req: Request, res: Response) => {
  const opts = extractFirmwareOptsFromQuery(req);
  const code = buildEsp32CamIno(opts);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sol_esp32_cam.ino"');
  res.send(code);
});

app.get('/api/hardware/flash-script', (_req: Request, res: Response) => {
  const script = buildWindowsFlashBat().replace(/\n/g, '\r\n');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="sol_flash_esp32.bat"');
  res.send(script);
});

let patrolStepIndex = 0;
const PATROL_MOVES: Array<{ dir: 'LEFT' | 'RIGHT' | 'FORWARD' | 'STOP'; left: number; right: number; pan: number }> = [
  { dir: 'FORWARD', left: 148, right: 148, pan: 90 },
  { dir: 'LEFT', left: -140, right: 140, pan: 65 },
  { dir: 'FORWARD', left: 148, right: 148, pan: 90 },
  { dir: 'RIGHT', left: 140, right: -140, pan: 115 },
  { dir: 'FORWARD', left: 148, right: 148, pan: 90 },
];

app.post('/api/game/detect-object', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const { imageBase64, patrolActive = true, targetType = 'bottle', useEsp32Cam = false } = req.body || {};

    let cleanBase64 = '';
    if (typeof imageBase64 === 'string' && imageBase64.length > 100) {
      cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    } else if (useEsp32Cam) {
      const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : Infinity;
      if ((!latestRobotCamBuffer || ageMs > 1800) && hardwareBridge.getEsp32CamUrl()) {
        await fetchSnapshotFromConfiguredEsp32Cam();
      }
      if (!latestRobotCamBuffer || Date.now() - latestRobotCamTs > 6000) {
        return res.json({
          found: false,
          confidence: 0,
          box: null,
          laserLocked: false,
          camOnline: false,
          waitingForCam: true,
          avoidanceActive: false,
          hardware: hardwareBridge.getCommand(),
        });
      }
      cleanBase64 = latestRobotCamBuffer.toString('base64');
    }

    if (!cleanBase64) {
      return res.status(400).json({ found: false, error: 'Missing camera frame' });
    }

    const requestedName = sanitizeUserPrompt(String(targetType || 'bottle'), 60) || 'bottle';

    const parsed = await analyzeLivePathAndTarget({
      imageBase64: cleanBase64,
      targetName: requestedName,
    });

    if (parsed && parsed.ok === false) {
      return res.json({
        found: false,
        confidence: 0,
        box: null,
        laserLocked: false,
        avoidanceActive: false,
        error: parsed.error || 'Gemini vision failed.',
        hardware: hardwareBridge.getCommand(),
      });
    }

    const isFound = Boolean(parsed?.found && (parsed?.confidence ?? 0) >= 0.45);
    const leftBlocked = Boolean(parsed?.leftBlocked);
    const centerBlocked = Boolean(parsed?.centerBlocked);
    const rightBlocked = Boolean(parsed?.rightBlocked);
    const rawAvoid = String(parsed?.avoidanceDir || 'CLEAR').toUpperCase();
    const avoidanceDir: 'CLEAR' | 'VEER_LEFT' | 'VEER_RIGHT' | 'REVERSE' =
      rawAvoid === 'VEER_LEFT' || rawAvoid === 'VEER_RIGHT' || rawAvoid === 'REVERSE' ? rawAvoid : 'CLEAR';
    const obstacleAlert = typeof parsed?.obstacleAlert === 'string' ? parsed.obstacleAlert.trim() : '';

    if (isFound) {
      const x = Math.max(0, Math.min(0.95, Number(parsed.x) || 0.35));
      const y = Math.max(0, Math.min(0.95, Number(parsed.y) || 0.25));
      const w = Math.max(0.08, Math.min(1 - x, Number(parsed.w) || 0.25));
      const h = Math.max(0.1, Math.min(1 - y, Number(parsed.h) || 0.45));
      const cx = x + w / 2;
      const cy = y + h / 2;

      const panAngle = Math.round(Math.max(25, Math.min(155, 90 + (0.5 - cx) * 65)));
      const tiltAngle = Math.round(Math.max(35, Math.min(145, 90 + (0.5 - cy) * 55)));
      const centered = cx >= 0.32 && cx <= 0.68;

      const hwCmd = hardwareBridge.updateCommand({
        dir: centered ? 'STOP' : cx < 0.32 ? 'LEFT' : 'RIGHT',
        leftMotor: centered ? 0 : cx < 0.32 ? -135 : 135,
        rightMotor: centered ? 0 : cx < 0.32 ? 135 : -135,
        laser: true,
        pan: panAngle,
        tilt: tiltAngle,
        eyeAnim: 'win',
        lookX: Math.round((cx - 0.5) * 200),
        lookY: Math.round((cy - 0.5) * 200),
        source: 'autonomous',
      });
      broadcastHardwareState();

      return res.json({
        found: true,
        camOnline: true,
        detectedLabel: typeof parsed?.detectedLabel === 'string' && parsed.detectedLabel.trim() ? parsed.detectedLabel.trim() : requestedName,
        confidence: Number(parsed.confidence || 0.9),
        box: { x, y, w, h, cx, cy },
        laserLocked: true,
        avoidanceActive: false,
        leftBlocked,
        centerBlocked,
        rightBlocked,
        avoidanceDir,
        obstacleAlert,
        hardware: hwCmd,
      });
    }

    // Active iPhone Live-Cam Close-Range Obstacle Avoidance
    let hwCmd = hardwareBridge.getCommand();
    let avoidanceActive = false;

    if (patrolActive) {
      if (centerBlocked || avoidanceDir !== 'CLEAR') {
        avoidanceActive = true;
        if (avoidanceDir === 'REVERSE' || (leftBlocked && centerBlocked && rightBlocked)) {
          hwCmd = hardwareBridge.updateCommand({
            dir: 'BACKWARD',
            leftMotor: -140,
            rightMotor: -140,
            laser: false,
            pan: 90,
            tilt: 90,
            eyeAnim: 'wall',
            source: 'autonomous',
          });
        } else if (avoidanceDir === 'VEER_LEFT' || (rightBlocked && !leftBlocked)) {
          hwCmd = hardwareBridge.updateCommand({
            dir: 'LEFT',
            leftMotor: -145,
            rightMotor: 145,
            laser: false,
            pan: 65,
            tilt: 90,
            eyeAnim: 'alert',
            source: 'autonomous',
          });
        } else {
          hwCmd = hardwareBridge.updateCommand({
            dir: 'RIGHT',
            leftMotor: 145,
            rightMotor: -145,
            laser: false,
            pan: 115,
            tilt: 90,
            eyeAnim: 'alert',
            source: 'autonomous',
          });
        }
      } else {
        const move = PATROL_MOVES[patrolStepIndex % PATROL_MOVES.length];
        patrolStepIndex += 1;
        hwCmd = hardwareBridge.updateCommand({
          dir: move.dir,
          leftMotor: move.left,
          rightMotor: move.right,
          laser: false,
          pan: move.pan,
          tilt: 90,
          eyeAnim: 'study',
          source: 'autonomous',
        });
      }
      broadcastHardwareState();
    }

    return res.json({
      found: false,
      confidence: 0,
      box: null,
      laserLocked: false,
      avoidanceActive,
      leftBlocked,
      centerBlocked,
      rightBlocked,
      avoidanceDir,
      obstacleAlert,
      hardware: hwCmd,
    });
  } catch (err: any) {
    return res.json({
      found: false,
      confidence: 0,
      laserLocked: false,
      avoidanceActive: false,
      error: err?.message,
    });
  }
});

// Live Savage Hinglish Roast Endpoint (Grok dark humor prioritized + multi-API fallback!)
app.post('/api/game/savage-roast', aiRateLimiter, async (req: Request, res: Response) => {
  const rawItem = sanitizeUserPrompt(req.body?.requestedObject || 'ye cheez', 120) || 'ye cheez';
  const lower = rawItem.toLowerCase();

  // Hidden GF secret line
  if (
    lower.includes('gf') ||
    lower.includes('girlfriend') ||
    lower.includes('bandi') ||
    lower.includes('setting')
  ) {
    return res.json({
      roast: 'Vo to bhagwan ne hi nahi di, use main kaha se dhundu!',
      isSecretGfJoke: true,
    });
  }

  const roast = await generateSavageRoastReply(rawItem);
  return res.json({ roast });
});

// Smart Cam Mode Inspection: /faces/ match + user personal data + AI Hinglish response
app.post('/api/vision/inspect', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const { imageBase64 = '', spokenQuestion = '', model = 'gemini-4-hydrogen' } = req.body || {};
    if (typeof imageBase64 !== 'string' || imageBase64.length < 100) {
      return res.status(400).json({ ok: false, text: 'Camera photo nahi mili, dubara click karo.' });
    }
    const clean = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(clean, 'base64');

    await laptopSentinelProcessor.syncFacesIfChanged();
    const idResult = await laptopSentinelProcessor.identifyFaceSilently(buf);
    const recognizedName = idResult.recognized && idResult.matchedName ? idResult.matchedName : null;
    const personData = laptopSentinelProcessor.getPersonDataContext(recognizedName || '');

    const aiRes = await inspectCamPhotoWithIdentity({
      imageBase64: clean,
      recognizedName,
      faceDetected: idResult.faceDetected,
      personContext: personData.contextString,
      spokenQuestion: typeof spokenQuestion === 'string' ? spokenQuestion : '',
      model,
    });

    return res.json({
      ok: true,
      text: aiRes.text,
      recognizedName,
      faceDetected: idResult.faceDetected,
      personDataConnected: Boolean(recognizedName),
      provider: aiRes.provider,
      model: aiRes.model,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      text: 'Photo analyze karne me issue aaya, dubara try karo.',
      error: err?.message,
    });
  }
});

// Chill Mode Surroundings Observer: detects visible room items & recognizes faces from /faces/
app.post('/api/chill/observe', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const { imageBase64 = '' } = req.body || {};
    if (typeof imageBase64 !== 'string' || imageBase64.length < 100) {
      return res.status(400).json({ ok: false, detectedItems: [], sceneSummary: 'Camera frame missing.' });
    }
    const clean = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(clean, 'base64');

    await laptopSentinelProcessor.syncFacesIfChanged();
    const idResult = await laptopSentinelProcessor.identifyFaceSilently(buf);
    const recognizedName = idResult.recognized && idResult.matchedName ? idResult.matchedName : null;
    const personData = laptopSentinelProcessor.getPersonDataContext(recognizedName || '');

    const observed = await observeSurroundingsForChill({
      imageBase64: clean,
      recognizedName,
      faceDetected: idResult.faceDetected,
      personContext: personData.contextString,
    });

    return res.json({
      ...observed,
      recognizedName,
      faceDetected: idResult.faceDetected,
      personDataConnected: Boolean(recognizedName),
      timestamp: Date.now(),
    });
  } catch (err: any) {
    return res.json({
      ok: false,
      sceneSummary: 'Chill scan retry ho raha hai...',
      detectedItems: [],
      recognizedName: null,
      faceDetected: false,
      remark: '',
      error: err?.message,
      timestamp: Date.now(),
    });
  }
});

// Real-Time Streaming Chat Endpoint (SSE: streams first tokens via Gemini 4 Hydrogen / Grok / Groq)
app.post('/api/chat/stream', aiRateLimiter, async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  res.flushHeaders?.();

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const writeSse = (payload: Record<string, any>) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  try {
    const {
      message = '',
      history = [],
      model = 'gemini-4-hydrogen',
      imageBase64,
      currentTasks = [],
      currentReminder = '',
      currentUpcoming = null,
    } = req.body || {};

    let rawAccumulated = '';
    let sentCleanLength = 0;
    let usedProvider = 'gemini';
    let usedModel = model;

    for await (const chunk of streamChatResponse({
      message: String(message || ''),
      history,
      model,
      imageBase64,
      currentTasks,
      currentReminder,
      currentUpcoming,
    })) {
      if (clientClosed) break;
      rawAccumulated += chunk.delta;
      usedProvider = chunk.provider;
      usedModel = chunk.model;

      // Never leak raw <<<ACTION>>> markers into spoken stream text
      const actionIdx = rawAccumulated.indexOf('<<<');
      const safeVisible = (actionIdx >= 0 ? rawAccumulated.slice(0, actionIdx) : rawAccumulated)
        .replace(/[*_#`~]/g, '');

      if (safeVisible.length > sentCleanLength) {
        const deltaText = safeVisible.slice(sentCleanLength);
        sentCleanLength = safeVisible.length;
        writeSse({ delta: deltaText, done: false, provider: usedProvider, model: usedModel });
      }
    }

    const { cleanText, action } = extractActionAndCleanText(rawAccumulated);
    writeSse({
      done: true,
      text: cleanText || "Haan Pranav, bol!",
      action,
      provider: usedProvider,
      model: usedModel,
    });
    if (!res.writableEnded) res.end();
  } catch (err: any) {
    console.error('Stream chat error:', err?.message || err);
    writeSse({
      done: true,
      error: true,
      text: isAnyAiConfigured()
        ? 'Network slow hai, ek second baad firse boliye.'
        : 'API key missing hai laptop server .env file me.',
      action: null,
    });
    if (!res.writableEnded) res.end();
  }
});

// Standard Non-Streaming Chat & Command Endpoint (multi-API failover)
app.post('/api/chat', aiRateLimiter, async (req: Request, res: Response) => {
  const {
    message = '',
    history = [],
    model = 'gemini-4-hydrogen',
    imageBase64,
    currentTasks = [],
    currentReminder = '',
    currentUpcoming = null,
  } = req.body || {};

  const result = await generateChatResponse({
    message: String(message || ''),
    history,
    model,
    imageBase64,
    currentTasks,
    currentReminder,
    currentUpcoming,
  });

  return res.status(200).json(result);
});

// Universal Free Voice Command Audio Endpoint (bypasses Chrome & iOS Web Speech API restrictions!)
app.post('/api/voice-command', aiRateLimiter, async (req: Request, res: Response) => {
  const {
    audioBase64 = '',
    mimeType = 'audio/webm',
    history = [],
    model = 'gemini-4-hydrogen',
    currentTasks = [],
    currentReminder = '',
    currentUpcoming = null,
  } = req.body || {};

  if (!audioBase64 || typeof audioBase64 !== 'string') {
    return res.status(400).json({ error: true, text: 'No audio captured. Hold or tap mic and speak clearly.' });
  }

  const result = await generateVoiceAudioUnderstanding({
    audioBase64,
    mimeType,
    history,
    model,
    currentTasks,
    currentReminder,
    currentUpcoming,
  });

  return res.status(200).json(result);
});

// Unified Soft Hindi TTS Endpoint (Swara/Neerja Edge Neural -> Gemini Soft Hindi TTS -> ElevenLabs Soft)
app.post('/api/tts', aiRateLimiter, async (req: Request, res: Response) => {
  try {
    const rawText = sanitizeUserPrompt(req.body?.text, 650);
    if (!rawText) {
      return res.status(400).json({ error: true, message: 'Missing text' });
    }
    const rawStyle = req.body?.style;
    const style: VoiceTtsStyle =
      rawStyle === 'meditation' || rawStyle === 'normal' ? rawStyle : 'soft';

    const audio = await generateBuntySpeech(rawText, style);
    if (!audio) {
      return res.status(503).json({ error: true, fallback: 'browser' });
    }

    res.setHeader('Content-Type', audio.contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-TTS-Provider', audio.provider);
    return res.send(audio.buffer);
  } catch (err: any) {
    return res.status(503).json({ error: true, fallback: 'browser', message: err?.message });
  }
});

// WebSocket hub for real-time iPhone Cam, 2nd Android Controller, & Hardware Chassis
const wss = new WebSocketServer({ noServer: true });
const monitorClients = new Set<WebSocket>();
const iphoneClients = new Set<WebSocket>();
const controllerClients = new Set<WebSocket>();
const robotCamClients = new Set<WebSocket>();
const robotViewerClients = new Set<WebSocket>();

function broadcastHardwareState() {
  const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : null;
  const esp32CamOnline = (ageMs !== null && ageMs < 4500) || robotCamClients.size > 0;
  const payload = JSON.stringify({
    type: 'hw_state',
    data: {
      ...hardwareBridge.getStatus(),
      controllerClients: controllerClients.size,
      robotCamClients: robotCamClients.size,
      esp32CamOnline,
    },
  });
  monitorClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
  iphoneClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
  controllerClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
  robotViewerClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
}

hardwareBridge.setOnGovernorTick(() => {
  broadcastHardwareState();
});

function broadcastSentinelResult(result: any, excludeWs?: WebSocket) {
  const payload = JSON.stringify({ type: 'sentinel_result', data: result });
  monitorClients.forEach((client) => {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
  iphoneClients.forEach((client) => {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastChestState(excludeWs?: WebSocket) {
  const payload = JSON.stringify({
    type: 'chest_state',
    data: hardwareBridge.getChestState(),
  });
  iphoneClients.forEach((c) => c !== excludeWs && c.readyState === WebSocket.OPEN && c.send(payload));
  controllerClients.forEach((c) => c !== excludeWs && c.readyState === WebSocket.OPEN && c.send(payload));
  monitorClients.forEach((c) => c !== excludeWs && c.readyState === WebSocket.OPEN && c.send(payload));
}

function broadcastChestCommand(command: Record<string, any>) {
  const payload = JSON.stringify({
    type: 'chest_command',
    data: command,
  });
  iphoneClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
  controllerClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(payload));
}

function broadcastMonitorState() {
  const payload = JSON.stringify({
    type: 'state_sync',
    data: {
      ...laptopStateStore.getPublicState(),
      todayProductiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
      connectedIphones: iphoneClients.size,
      controllerClients: controllerClients.size,
      connectedHardware: hardwareBridge.getStatus().connectedHardwareClients,
    },
  });
  monitorClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
  iphoneClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
  controllerClients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;
  const role = pathname === '/ws/hardware' ? 'hardware' : url.searchParams.get('role') || 'iphone';

  if (role === 'hardware') {
    hardwareBridge.registerHardwareClient(ws);
    broadcastHardwareState();
    broadcastMonitorState();
  } else if (role === 'controller') {
    controllerClients.add(ws);
    ws.send(
      JSON.stringify({
        type: 'hw_state',
        data: {
          ...hardwareBridge.getStatus(),
          controllerClients: controllerClients.size,
          robotCamClients: robotCamClients.size,
        },
      })
    );
    ws.send(JSON.stringify({ type: 'chest_state', data: hardwareBridge.getChestState() }));
    ws.send(
      JSON.stringify({
        type: 'state_sync',
        data: {
          ...laptopStateStore.getPublicState(),
          todayProductiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
          connectedIphones: iphoneClients.size,
          controllerClients: controllerClients.size,
          connectedHardware: hardwareBridge.getStatus().connectedHardwareClients,
        },
      })
    );
    broadcastHardwareState();
  } else if (role === 'robot_cam') {
    robotCamClients.add(ws);
    broadcastHardwareState();
  } else if (role === 'robot_viewer') {
    robotViewerClients.add(ws);
    const ageMs = latestRobotCamTs > 0 ? Date.now() - latestRobotCamTs : null;
    ws.send(
      JSON.stringify({
        type: 'hw_state',
        data: {
          ...hardwareBridge.getStatus(),
          controllerClients: controllerClients.size,
          robotCamClients: robotCamClients.size,
          esp32CamOnline: (ageMs !== null && ageMs < 4500) || robotCamClients.size > 0,
        },
      })
    );
    if (latestRobotCamBuffer && ageMs !== null && ageMs < 5000 && ws.readyState === WebSocket.OPEN) {
      ws.send(latestRobotCamBuffer);
    }
  } else if (role === 'monitor') {
    monitorClients.add(ws);
    ws.send(JSON.stringify({ type: 'sentinel_result', data: laptopSentinelProcessor.getSnapshot() }));
    ws.send(
      JSON.stringify({
        type: 'hw_state',
        data: {
          ...hardwareBridge.getStatus(),
          controllerClients: controllerClients.size,
          robotCamClients: robotCamClients.size,
        },
      })
    );
    ws.send(
      JSON.stringify({
        type: 'state_sync',
        data: {
          ...laptopStateStore.getPublicState(),
          todayProductiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
          connectedIphones: iphoneClients.size,
          controllerClients: controllerClients.size,
          connectedHardware: hardwareBridge.getStatus().connectedHardwareClients,
        },
      })
    );
  } else {
    iphoneClients.add(ws);
    ws.send(JSON.stringify({ type: 'sentinel_result', data: laptopSentinelProcessor.getSnapshot() }));
    ws.send(JSON.stringify({ type: 'chest_state', data: hardwareBridge.getChestState() }));
    broadcastMonitorState();
  }

  ws.on('message', async (data: Buffer | ArrayBuffer | Buffer[] | string, isBinary: boolean) => {
    try {
      if (isBinary) {
        const buffer = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);

        if (role === 'robot_cam') {
          broadcastRobotCamBuffer(buffer);
          return;
        }

        const result = await laptopSentinelProcessor.processJpegFrame(buffer);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'sentinel_result', data: result }));
        }
        broadcastSentinelResult(result, ws);
        return;
      }

      const raw = data.toString();
      if (raw.length > 2 * 1024 * 1024) return;
      const parsed = JSON.parse(raw);

      if (parsed.type === 'robot_frame' && typeof parsed.imageBase64 === 'string') {
        const clean = parsed.imageBase64.replace(/^data:image\/\w+;base64,/, '');
        const buffer = Buffer.from(clean, 'base64');
        broadcastRobotCamBuffer(buffer);
      } else if (parsed.type === 'joy' || parsed.type === 'hw_cmd') {
        const dir = parsed.dir || 'STOP';
        const autoLookX = dir === 'LEFT' ? -75 : dir === 'RIGHT' ? 75 : 0;
        const autoLookY = dir === 'FORWARD' ? -45 : dir === 'BACKWARD' ? 55 : 0;
        hardwareBridge.updateCommand({
          dir,
          leftMotor: Number(parsed.leftMotor ?? parsed.left ?? 0),
          rightMotor: Number(parsed.rightMotor ?? parsed.right ?? 0),
          laser: Boolean(parsed.laser),
          pan: parsed.pan !== undefined ? Number(parsed.pan) : hardwareBridge.getCommand().pan,
          tilt: parsed.tilt !== undefined ? Number(parsed.tilt) : hardwareBridge.getCommand().tilt,
          speedScale: parsed.speedScale !== undefined ? Number(parsed.speedScale) : hardwareBridge.getCommand().speedScale,
          eyeAnim: parsed.eyeAnim || 'control',
          lookX: parsed.lookX !== undefined ? Number(parsed.lookX) : autoLookX,
          lookY: parsed.lookY !== undefined ? Number(parsed.lookY) : autoLookY,
          source: 'controller',
        });
        broadcastHardwareState();
      } else if (parsed.type === 'speak_on_iphone' && typeof parsed.text === 'string') {
        const speakPayload = JSON.stringify({ type: 'speak_on_iphone', text: parsed.text });
        iphoneClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(speakPayload));
        robotCamClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(speakPayload));
        robotViewerClients.forEach((c) => c.readyState === WebSocket.OPEN && c.send(speakPayload));
      } else if (parsed.type === 'frame' && typeof parsed.imageBase64 === 'string') {
        const clean = parsed.imageBase64.replace(/^data:image\/\w+;base64,/, '');
        const buffer = Buffer.from(clean, 'base64');
        const result = await laptopSentinelProcessor.processJpegFrame(buffer);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'sentinel_result', data: result }));
        }
        broadcastSentinelResult(result, ws);
      } else if (parsed.type === 'alert') {
        const result = laptopSentinelProcessor.setManualAlert(Boolean(parsed.active));
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'sentinel_result', data: result }));
        }
        broadcastSentinelResult(result, ws);
      } else if (parsed.type === 'chest_state_update' && parsed.data && typeof parsed.data === 'object') {
        hardwareBridge.updateChestState(parsed.data);
        broadcastChestState(ws);
        broadcastHardwareState();
      } else if (parsed.type === 'chest_command' && parsed.data && typeof parsed.data === 'object') {
        broadcastChestCommand(parsed.data);
      }
    } catch {
      // Ignore malformed packets
    }
  });

  ws.on('error', () => {
    // Prevent unhandled WS socket errors from crashing process
  });

  ws.on('close', () => {
    monitorClients.delete(ws);
    robotViewerClients.delete(ws);
    if (role === 'hardware') {
      hardwareBridge.removeHardwareClient(ws);
      broadcastHardwareState();
      broadcastMonitorState();
    } else if (role === 'controller') {
      controllerClients.delete(ws);
      if (controllerClients.size === 0) {
        hardwareBridge.stopAll();
      }
      broadcastHardwareState();
    } else if (role === 'robot_cam') {
      robotCamClients.delete(ws);
      hardwareBridge.stopAll();
      broadcastHardwareState();
    } else if (iphoneClients.delete(ws)) {
      broadcastMonitorState();
    }
  });
});

function attachWsUpgrade(server: http.Server | https.Server) {
  server.on('upgrade', (request, socket, head) => {
    const pathname = (request.url || '').split('?')[0];
    if (pathname === '/ws/sentinel' || pathname === '/ws/hardware') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });
}

// Setup Vite middleware in dev or static files in production
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  // 1. Primary HTTP Server (port 3000 - required for AI Studio preview & Laptop monitor)
  const httpServer = http.createServer(app);
  attachWsUpgrade(httpServer);
  httpServer.on('error', (err) => {
    console.error('Primary HTTP server error:', err);
    process.exit(1);
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // Vite 8 injects @vite/client even with hmr:false; strip transport.connect() so proxied HTTPS/tunnels never fail WS
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result?.code) {
          const safeCode = result.code.replace(
            /transport\.connect\(createHMRHandler\([^)]*\)\);?/g,
            '/* HMR WebSocket disabled in middleware mode */'
          );
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          return res.send(safeCode);
        }
      } catch {
        // Fallback to standard middleware
      }
      return next();
    });

    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    const ips = getLocalLanIps();
    console.log(`\n=== SOL LAPTOP SERVER ACTIVE (${process.platform}) ===`);
    console.log(`Laptop Monitor UI : http://localhost:${PORT}/?mode=laptop`);
    console.log(`Local Preview UI  : http://localhost:${PORT}`);
    if (ips.length > 0) {
      console.log(`LAN HTTP URL      : http://${ips[0]}:${PORT}`);
    }
    solMdnsResponder.start();
    // Warm up Laptop WASM face detection model once port 3000 is already serving
    setTimeout(() => {
      void laptopSentinelProcessor.init();
    }, 150);
  });

  // 2. Companion HTTPS Server (port 3443 - unlocks iPhone Camera + Mic & Vercel LAN HTTPS!)
  if (process.env.DISABLE_HTTPS !== 'true') {
    try {
      const creds = await getOrCreateLocalCert();
      const httpsServer = https.createServer(creds, app);
      attachWsUpgrade(httpsServer);
      httpsServer.on('error', (err: any) => {
        console.info('Optional companion HTTPS server skipped:', err?.message);
      });
      httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
        const ips = getLocalLanIps();
        const ip = ips[0] || 'localhost';
        console.log(`HTTPS Backend URL : https://${ip}:${HTTPS_PORT} (Camera, Mic & Vercel Ready)`);
        console.log(`================================\n`);
      });
    } catch (err: any) {
      console.info('Optional companion HTTPS server skipped:', err?.message);
    }
  }
  // Automatically start free Any-Network HTTPS Tunnel on Windows/Mac laptop (or when SOL_PUBLIC_TUNNEL=true)
  const shouldAutoTunnel =
    process.env.DISABLE_TUNNEL !== 'true' &&
    (process.platform === 'win32' || process.platform === 'darwin' || process.env.SOL_PUBLIC_TUNNEL === 'true');

  if (shouldAutoTunnel) {
    publicTunnelManager
      .start(PORT)
      .then((tunnelState) => {
        broadcastMonitorState();
        if (tunnelState.status === 'active' && tunnelState.publicUrl) {
          console.log(`\n=== ANY-NETWORK LINKS (FOR VERCEL UI & 2ND PHONE) ===`);
          console.log(`Provider          : ${tunnelState.provider}`);
          console.log(`Backend API URL   : ${tunnelState.publicUrl}`);
          console.log(`2nd Android Ctrl  : ${tunnelState.publicUrl}/?mode=controller`);
          console.log(`==================================================\n`);
        }
      })
      .catch(() => {});
  }
}

process.on('SIGINT', () => {
  solMdnsResponder.stop();
  publicTunnelManager.stop();
  process.exit(0);
});
process.on('SIGTERM', () => {
  solMdnsResponder.stop();
  publicTunnelManager.stop();
  process.exit(0);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
