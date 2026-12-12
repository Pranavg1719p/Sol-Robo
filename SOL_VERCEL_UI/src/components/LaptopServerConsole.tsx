import React, { useEffect, useState } from 'react';
import {
  Server,
  Smartphone,
  Cpu,
  Timer,
  Copy,
  Check,
  ShieldAlert,
  UserCheck,
  PauseCircle,
  VolumeX,
  ArrowLeft,
  Wifi,
  ScanFace,
  Trash2,
  ShieldCheck,
  Gamepad2,
  Zap,
  Usb,
  Download,
  Globe,
  Loader2,
  FolderOpen,
  RefreshCw,
  Upload,
  Lock,
  Gauge,
} from 'lucide-react';
import { formatProductiveTime } from './StudySentinel';
import { TaskItem, UpcomingTask, HardwareCommand } from '../types';
import { webSerialHardware } from '../utils/webSerialHardware';
import { HardwareFlashModal } from './HardwareFlashModal';
import { resolveBackendUrl } from '../utils/backendConfig';

interface LaptopServerConsoleProps {
  onSwitchToIphoneView: () => void;
}

interface TunnelState {
  status: 'idle' | 'starting' | 'active' | 'error';
  publicUrl: string | null;
  provider: string | null;
  isFixed?: boolean;
  message: string;
}

interface FolderPerson {
  name: string;
  count: number;
  files: string[];
}

interface NetworkInfo {
  hostname: string;
  ips: string[];
  httpPort: number;
  httpsPort: number;
  iphoneUrlHttps: string;
  iphoneUrlHttp: string;
  controllerUrlHttp?: string;
  controllerUrlHttps?: string;
  hardwareWsUrl?: string;
  publicUrl?: string | null;
  publicIphoneUrl?: string | null;
  publicControllerUrl?: string | null;
  publicHardwareWsUrl?: string | null;
  isCloudHosted?: boolean;
  tunnel?: TunnelState;
}

export const LaptopServerConsole: React.FC<LaptopServerConsoleProps> = ({ onSwitchToIphoneView }) => {
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [sentinel, setSentinel] = useState<any>(null);
  const [connectedIphones, setConnectedIphones] = useState<number>(0);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [reminder, setReminder] = useState<string>('Keep going!');
  const [upcoming, setUpcoming] = useState<UpcomingTask | null>(null);
  const [ownerName, setOwnerName] = useState<string>('Pranav');
  const [enrolledCount, setEnrolledCount] = useState<number>(0);
  const [enrollStatus, setEnrollStatus] = useState<string | null>(null);
  const [frameUrl, setFrameUrl] = useState<string>('');
  const [hasFrame, setHasFrame] = useState<boolean>(false);
  const [hwCommand, setHwCommand] = useState<HardwareCommand | null>(null);
  const [hwClients, setHwClients] = useState<number>(0);
  const [controllerClients, setControllerClients] = useState<number>(0);
  const [esp32Webhook, setEsp32Webhook] = useState<string>('');
  const [esp32CamUrl, setEsp32CamUrl] = useState<string>('');
  const [esp32CamOnline, setEsp32CamOnline] = useState<boolean>(false);
  const [webhookSaved, setWebhookSaved] = useState<boolean>(false);
  const [serialConnected, setSerialConnected] = useState<boolean>(webSerialHardware.getIsConnected());
  const [copiedController, setCopiedController] = useState<boolean>(false);
  const [tunnelLoading, setTunnelLoading] = useState<boolean>(false);
  const [copiedPublic, setCopiedPublic] = useState<boolean>(false);
  const [isFlashGuideOpen, setIsFlashGuideOpen] = useState<boolean>(false);

  // 1 Fixed Permanent Link settings
  const [showFixedSetup, setShowFixedSetup] = useState<boolean>(false);
  const [ngrokDomain, setNgrokDomain] = useState<string>('');
  const [ngrokAuthToken, setNgrokAuthToken] = useState<string>('');
  const [cloudflareToken, setCloudflareToken] = useState<string>('');
  const [customFixedUrl, setCustomFixedUrl] = useState<string>('');
  const [fixedSaveMsg, setFixedSaveMsg] = useState<string | null>(null);

  // /faces/<PersonName>/ folder state
  const [facesDir, setFacesDir] = useState<string>('faces/');
  const [folderPeople, setFolderPeople] = useState<FolderPerson[]>([]);
  const [uploadPersonName, setUploadPersonName] = useState<string>('Pranav');
  const [uploadingFaces, setUploadingFaces] = useState<boolean>(false);

  // Fetch Laptop LAN network URLs for iPhone 11 & 2nd Android Controller
  useEffect(() => {
    fetch('/api/network-info')
      .then((r) => r.json())
      .then(setNetworkInfo)
      .catch(() => {});

    // Refresh once after 3.5s so auto-started laptop public tunnel shows automatically
    const tunnelRefresh = setTimeout(() => {
      fetch('/api/network-info')
        .then((r) => r.json())
        .then(setNetworkInfo)
        .catch(() => {});
    }, 3500);

    fetch('/api/hardware/status')
      .then((r) => r.json())
      .then((data) => {
        if (data.command) {
          setHwCommand(data.command);
        }
        if (typeof data.connectedHardwareClients === 'number') setHwClients(data.connectedHardwareClients);
        if (typeof data.controllerClients === 'number') setControllerClients(data.controllerClients);
        if (typeof data.esp32WebhookUrl === 'string') setEsp32Webhook(data.esp32WebhookUrl);
        if (typeof data.esp32CamUrl === 'string') setEsp32CamUrl(data.esp32CamUrl);
        if (typeof data.esp32CamOnline === 'boolean') setEsp32CamOnline(data.esp32CamOnline);
      })
      .catch(() => {});

    fetch('/api/state')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.tasks)) setTasks(data.tasks);
        if (typeof data.reminder === 'string') setReminder(data.reminder);
        if (data.upcomingTask) setUpcoming(data.upcomingTask);
        if (typeof data.ownerName === 'string') {
          setOwnerName(data.ownerName);
          setUploadPersonName(data.ownerName);
        }
        if (typeof data.enrolledCount === 'number') setEnrolledCount(data.enrolledCount);
      })
      .catch(() => {});

    fetch('/api/tunnel/config')
      .then((r) => r.json())
      .then((data) => {
        const cfg = data?.config || {};
        if (cfg.ngrokDomain) setNgrokDomain(cfg.ngrokDomain);
        if (cfg.ngrokAuthToken) setNgrokAuthToken(cfg.ngrokAuthToken);
        if (cfg.cloudflareToken) setCloudflareToken(cfg.cloudflareToken);
        if (cfg.customFixedUrl) setCustomFixedUrl(cfg.customFixedUrl);
      })
      .catch(() => {});

    fetch('/api/sentinel/faces')
      .then((r) => r.json())
      .then((data) => {
        if (data?.facesDir) setFacesDir(data.facesDir);
        if (Array.isArray(data?.people)) setFolderPeople(data.people);
      })
      .catch(() => {});

    return () => clearTimeout(tunnelRefresh);
  }, []);

  // Listen to Laptop Server WebSocket telemetry as silent monitor
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/sentinel?role=monitor`);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'sentinel_result') {
          setSentinel(msg.data);
          if (typeof msg.data?.enrolledCount === 'number') {
            setEnrolledCount(msg.data.enrolledCount);
          }
          setFrameUrl(resolveBackendUrl(`/api/sentinel/latest-frame?t=${Date.now()}`));
          setHasFrame(true);
        } else if (msg.type === 'hw_state' && msg.data) {
          if (msg.data.command) {
            setHwCommand(msg.data.command);
            if (webSerialHardware.getIsConnected()) {
              void webSerialHardware.sendCommand(msg.data.command);
            }
          }
          if (typeof msg.data.connectedHardwareClients === 'number') {
            setHwClients(msg.data.connectedHardwareClients);
          }
          if (typeof msg.data.controllerClients === 'number') {
            setControllerClients(msg.data.controllerClients);
          }
          if (typeof msg.data.esp32CamOnline === 'boolean') {
            setEsp32CamOnline(msg.data.esp32CamOnline);
          }
        } else if (msg.type === 'state_sync') {
          if (typeof msg.data.connectedIphones === 'number') {
            setConnectedIphones(msg.data.connectedIphones);
          }
          if (typeof msg.data.connectedHardware === 'number') {
            setHwClients(msg.data.connectedHardware);
          }
          if (typeof msg.data.controllerClients === 'number') {
            setControllerClients(msg.data.controllerClients);
          }
          if (Array.isArray(msg.data.tasks)) setTasks(msg.data.tasks);
          if (typeof msg.data.reminder === 'string') setReminder(msg.data.reminder);
          if (msg.data.upcomingTask) setUpcoming(msg.data.upcomingTask);
          if (typeof msg.data.ownerName === 'string') setOwnerName(msg.data.ownerName);
          if (typeof msg.data.enrolledCount === 'number') setEnrolledCount(msg.data.enrolledCount);
        }
      } catch {
        // Ignore
      }
    };

    return () => ws.close();
  }, []);

  const copyIphoneUrl = () => {
    if (!networkInfo?.iphoneUrlHttps) return;
    navigator.clipboard?.writeText(networkInfo.iphoneUrlHttps);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleEnrollFromLatestFrame = async () => {
    setEnrollStatus('Extracting 128-d face signature...');
    try {
      const resp = await fetch('/api/sentinel/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: ownerName || 'Pranav' }),
      });
      const data = await resp.json();
      setEnrollStatus(data.message || (data.ok ? 'Enrolled!' : 'Failed'));
      if (typeof data.enrolledCount === 'number') setEnrolledCount(data.enrolledCount);
    } catch {
      setEnrollStatus('Failed to enroll current frame.');
    } finally {
      setTimeout(() => setEnrollStatus(null), 3500);
    }
  };

  const handleClearEnrolled = async () => {
    await fetch('/api/sentinel/enroll', { method: 'DELETE' }).catch(() => {});
    setEnrolledCount(0);
    setEnrollStatus('Face ID reset to count-based mode.');
    setTimeout(() => setEnrollStatus(null), 2500);
  };

  const refreshNetworkInfo = async () => {
    try {
      const r = await fetch('/api/network-info');
      const info = await r.json();
      setNetworkInfo(info);
    } catch {
      // Ignore
    }
  };

  const handleTogglePublicTunnel = async (provider?: 'auto' | 'ngrok') => {
    setTunnelLoading(true);
    try {
      const isRunning = networkInfo?.tunnel?.status === 'active';
      await fetch(isRunning ? '/api/tunnel/stop' : '/api/tunnel/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: isRunning ? undefined : JSON.stringify({ provider: provider || 'auto' }),
      });
      await refreshNetworkInfo();
    } catch {
      // Ignore
    } finally {
      setTunnelLoading(false);
    }
  };

  const copyPublicIphoneUrl = () => {
    const url = networkInfo?.publicIphoneUrl;
    if (!url) return;
    navigator.clipboard?.writeText(url);
    setCopiedPublic(true);
    setTimeout(() => setCopiedPublic(false), 2000);
  };

  const copyControllerUrl = () => {
    const url = networkInfo?.publicControllerUrl || networkInfo?.controllerUrlHttp;
    if (!url) return;
    navigator.clipboard?.writeText(url);
    setCopiedController(true);
    setTimeout(() => setCopiedController(false), 2000);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    await fetch('/api/hardware/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ esp32WebhookUrl: esp32Webhook, esp32CamUrl }),
    }).catch(() => {});
    setWebhookSaved(true);
    setTimeout(() => setWebhookSaved(false), 2000);
  };

  const handleConnectUsbSerial = async () => {
    if (serialConnected) {
      await webSerialHardware.disconnect();
      setSerialConnected(false);
    } else {
      const ok = await webSerialHardware.connect();
      setSerialConnected(ok);
    }
  };

  const handleGlobalSpeedChange = async (pct: number) => {
    const clamped = Math.max(15, Math.min(100, Math.round(pct)));
    if (webSerialHardware.getIsConnected()) {
      await webSerialHardware.setSpeedPct(clamped);
    }
    fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speedScale: clamped / 100, source: 'controller' }),
    }).catch(() => {});
  };

  const handleSaveFixedLinkConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setTunnelLoading(true);
    setFixedSaveMsg('Saving & locking fixed link...');
    try {
      const r = await fetch('/api/tunnel/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ngrokDomain,
          ngrokAuthToken,
          cloudflareToken,
          customFixedUrl,
          startNow: true,
        }),
      });
      const data = await r.json();
      await refreshNetworkInfo();
      setFixedSaveMsg(
        data?.tunnel?.publicUrl
          ? `Locked: ${data.tunnel.publicUrl}`
          : data?.tunnel?.message || 'Configuration saved!'
      );
    } catch {
      setFixedSaveMsg('Failed to update fixed link settings.');
    } finally {
      setTunnelLoading(false);
      setTimeout(() => setFixedSaveMsg(null), 5000);
    }
  };

  const handleSyncFacesFolder = async () => {
    setEnrollStatus('Scanning /faces folders...');
    try {
      const r = await fetch('/api/sentinel/faces/sync', { method: 'POST' });
      const data = await r.json();
      if (Array.isArray(data.people)) setFolderPeople(data.people);
      if (typeof data.totalSamples === 'number') setEnrolledCount(data.totalSamples);
      setEnrollStatus(`Indexed ${data.totalSamples ?? 0} photo(s) from /faces/!`);
    } catch {
      setEnrollStatus('Folder scan failed.');
    } finally {
      setTimeout(() => setEnrollStatus(null), 3500);
    }
  };

  const handleUploadFaceFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const person = uploadPersonName.trim() || ownerName || 'Pranav';
    setUploadingFaces(true);
    setEnrollStatus(`Uploading ${files.length} photo(s) into /faces/${person}/...`);

    try {
      let lastRes: any = null;
      for (const file of Array.from(files)) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const resp = await fetch('/api/sentinel/faces/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ personName: person, imageBase64: dataUrl }),
        });
        lastRes = await resp.json();
      }
      if (Array.isArray(lastRes?.people)) setFolderPeople(lastRes.people);
      if (typeof lastRes?.totalSamples === 'number') setEnrolledCount(lastRes.totalSamples);
      setEnrollStatus(lastRes?.message || `Saved into /faces/${person}/!`);
    } catch {
      setEnrollStatus('Photo upload failed.');
    } finally {
      setUploadingFaces(false);
      e.target.value = '';
      setTimeout(() => setEnrollStatus(null), 4000);
    }
  };

  const handleDeleteFolderPerson = async (person: string) => {
    try {
      const r = await fetch(`/api/sentinel/faces/${encodeURIComponent(person)}`, { method: 'DELETE' });
      const data = await r.json();
      if (Array.isArray(data.people)) setFolderPeople(data.people);
      if (typeof data.snapshot?.enrolledCount === 'number') setEnrolledCount(data.snapshot.enrolledCount);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="w-screen h-screen bg-black text-neutral-100 p-4 sm:p-6 overflow-y-auto font-sans">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-neutral-800">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-neutral-900 border border-neutral-700 glow-silver">
              <Server className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-bold tracking-wider text-white uppercase font-mono">
                SOL Laptop Processing Server
              </h1>
              <p className="text-xs text-neutral-400 font-mono flex items-center gap-2">
                <VolumeX className="w-3.5 h-3.5 text-neutral-500" />
                <span>Silent Server Mode — Sound & Companion App run exclusively on iPhone</span>
              </p>
            </div>
          </div>

          <button
            onClick={onSwitchToIphoneView}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-xs font-semibold text-white transition-all cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Open Companion UI</span>
          </button>
        </div>

        {/* Main Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: iPhone Connection & Live Stream Monitor */}
          <div className="lg:col-span-7 space-y-4">
            {/* Connect iPhone Card (Any Network 4G/5G + Same Wi-Fi) */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-3 glow-silver">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold uppercase font-mono text-white">
                  <Globe className="w-4 h-4 text-emerald-400" />
                  <span>Any-Network Link (No Same Hotspot Needed)</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                    connectedIphones > 0
                      ? 'bg-emerald-950/80 border-emerald-700 text-emerald-300'
                      : 'bg-neutral-900 border-neutral-700 text-neutral-400'
                  }`}
                >
                  {connectedIphones > 0 ? `${connectedIphones} iPhone Streaming` : 'Waiting for iPhone'}
                </span>
              </div>

              {/* Public Anywhere Link (1 Fixed Permanent URL or Temporary Auto Tunnel) */}
              {networkInfo?.publicIphoneUrl ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 bg-black border border-emerald-700/70 rounded-xl px-3 py-2">
                    {networkInfo.tunnel?.isFixed ? (
                      <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Globe className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <code className="text-xs sm:text-sm text-emerald-300 font-mono flex-1 truncate select-all">
                      {networkInfo.publicIphoneUrl}
                    </code>
                    <button
                      onClick={copyPublicIphoneUrl}
                      className="px-2.5 py-1 rounded-lg bg-emerald-400 text-black text-xs font-bold hover:bg-emerald-300 flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedPublic ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedPublic ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-400">
                    <span>
                      {networkInfo.tunnel?.isFixed
                        ? '1 FIXED PERMANENT URL — Add to iPhone Home Screen once & it never changes!'
                        : 'Temporary Quick Link (rotates on restart) — click "Lock 1 Fixed URL" to keep same link forever.'}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => setShowFixedSetup((s) => !s)}
                        className="px-2.5 py-1 rounded-lg bg-white text-black text-[10px] font-bold hover:bg-neutral-200 cursor-pointer"
                      >
                        {showFixedSetup ? 'Hide Setup' : 'Lock 1 Fixed URL'}
                      </button>
                      {!networkInfo.isCloudHosted && (
                        <button
                          onClick={() => handleTogglePublicTunnel('auto')}
                          disabled={tunnelLoading}
                          className="px-2.5 py-1 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-[10px] font-mono text-neutral-300 cursor-pointer"
                        >
                          Stop
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-black border border-neutral-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5 flex-1 min-w-[200px]">
                    <div className="text-xs font-semibold text-white">
                      Use iPhone &amp; 2nd Phone on Mobile Data (4G/5G)
                    </div>
                    <div className="text-[11px] text-neutral-400">
                      {networkInfo?.tunnel?.message || 'Starts a free encrypted HTTPS tunnel from your laptop — no hotspot needed.'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleTogglePublicTunnel('auto')}
                      disabled={tunnelLoading}
                      className="px-3 py-2 rounded-xl bg-white text-black text-xs font-bold hover:bg-neutral-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {tunnelLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
                      <span>{tunnelLoading ? 'Connecting…' : 'Enable Any-Network'}</span>
                    </button>
                    <button
                      onClick={() => setShowFixedSetup((s) => !s)}
                      className="px-2.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-[11px] font-mono text-white cursor-pointer"
                    >
                      1 Fixed Link
                    </button>
                  </div>
                </div>
              )}

              {/* 1 Fixed Permanent URL Setup Drawer */}
              {showFixedSetup && (
                <form
                  onSubmit={handleSaveFixedLinkConfig}
                  className="p-3 rounded-xl bg-black border border-neutral-700 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-white flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Set 1 Fixed Permanent Link (For Safari + Home Screen App)</span>
                    </span>
                  </div>
                  <p className="text-[11px] text-neutral-400 leading-snug">
                    Best Free Option: Create a free ngrok account, claim 1 free Static Domain in ngrok dashboard, and paste it below. Every restart will give the exact same link!
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      id="sol-ngrok-domain"
                      name="ngrokDomain"
                      type="text"
                      aria-label="ngrok static domain"
                      autoComplete="off"
                      value={ngrokDomain}
                      onChange={(e) => setNgrokDomain(e.target.value)}
                      placeholder="ngrok static domain (e.g. sol-pranav.ngrok-free.app)"
                      className="px-2.5 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                    />
                    <input
                      id="sol-ngrok-token"
                      name="ngrokAuthToken"
                      type="password"
                      aria-label="ngrok auth token"
                      autoComplete="new-password"
                      value={ngrokAuthToken}
                      onChange={(e) => setNgrokAuthToken(e.target.value)}
                      placeholder="ngrok Authtoken (saved once on laptop)"
                      className="px-2.5 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                    />
                    <input
                      id="sol-custom-fixed-url"
                      name="customFixedUrl"
                      type="text"
                      aria-label="Custom fixed tunnel URL"
                      autoComplete="url"
                      value={customFixedUrl}
                      onChange={(e) => setCustomFixedUrl(e.target.value)}
                      placeholder="Or Custom Fixed URL (Cloudflare / Tailscale)"
                      className="px-2.5 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                    />
                    <input
                      id="sol-cloudflare-token"
                      name="cloudflareToken"
                      type="password"
                      aria-label="Cloudflare tunnel token"
                      autoComplete="new-password"
                      value={cloudflareToken}
                      onChange={(e) => setCloudflareToken(e.target.value)}
                      placeholder="Optional Cloudflare Named Tunnel Token"
                      className="px-2.5 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono text-emerald-300 truncate">{fixedSaveMsg || ''}</span>
                    <button
                      type="submit"
                      disabled={tunnelLoading}
                      className="px-3 py-1.5 rounded-lg bg-white text-black text-xs font-bold hover:bg-neutral-200 cursor-pointer shrink-0"
                    >
                      Save &amp; Start Fixed URL
                    </button>
                  </div>
                </form>
              )}

              {/* Same Wi-Fi Fallback Link */}
              <div className="pt-2 border-t border-neutral-900 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-neutral-400 uppercase">
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Same Wi-Fi Local HTTPS Fallback</span>
                </div>
                <div className="flex items-center gap-2 bg-black border border-neutral-800 rounded-xl px-3 py-1.5">
                  <Wifi className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                  <code className="text-xs text-neutral-300 font-mono flex-1 truncate select-all">
                    {networkInfo?.iphoneUrlHttps || 'https://<LAPTOP_IP>:3443'}
                  </code>
                  <button
                    onClick={copyIphoneUrl}
                    className="px-2 py-0.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <p className="text-[10px] text-neutral-500 leading-relaxed">
                  For local Wi-Fi PWA trust only, install{' '}
                  <a href={resolveBackendUrl('/api/sol-cert.cer')} className="text-neutral-300 underline">
                    Laptop Trust Profile
                  </a>
                  . In PowerShell (Admin) allow LAN ports if needed:{' '}
                  <code className="text-neutral-400 select-all">
                    netsh advfirewall firewall add rule name=&quot;SOL Server&quot; dir=in action=allow protocol=TCP localport=3000,3443
                  </code>
                </p>
              </div>
            </div>

            {/* Live Incoming iPhone Cam Feed (Processed on Laptop) */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-mono">
                <div className="flex items-center gap-2 text-white font-bold">
                  <Cpu className="w-4 h-4 text-neutral-300" />
                  <span>Incoming iPhone Camera Feed (Laptop Face Recognition)</span>
                </div>
                <span className="text-[11px] text-neutral-400">
                  {sentinel ? `${sentinel.inferenceMs || 0} ms / frame` : 'Idle'}
                </span>
              </div>

              <div className="relative w-full aspect-video bg-black rounded-xl border border-neutral-800 overflow-hidden flex items-center justify-center">
                {hasFrame && frameUrl ? (
                  <img
                    src={frameUrl}
                    alt="iPhone Cam Stream"
                    onError={() => setHasFrame(false)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="text-center space-y-1.5 p-6">
                    <Smartphone className="w-8 h-8 text-neutral-600 mx-auto" />
                    <p className="text-xs text-neutral-400 font-mono">No active iPhone camera stream yet</p>
                    <p className="text-[11px] text-neutral-600">
                      Open SOL on your iPhone and allow Camera — frames stream here for real-time Face Recognition.
                    </p>
                  </div>
                )}

                {hasFrame && sentinel?.userBox && (
                  <div
                    className="absolute border-2 border-emerald-400 pointer-events-none"
                    style={{
                      left: `${sentinel.userBox.x * 100}%`,
                      top: `${sentinel.userBox.y * 100}%`,
                      width: `${sentinel.userBox.w * 100}%`,
                      height: `${sentinel.userBox.h * 100}%`,
                    }}
                  >
                    <span className="px-1 bg-emerald-500 text-black text-[9px] font-mono font-bold">
                      {sentinel.userBox.label || ownerName}
                    </span>
                  </div>
                )}

                {hasFrame && sentinel?.intruderBox && (
                  <div
                    className="absolute border-2 border-red-500 pointer-events-none"
                    style={{
                      left: `${sentinel.intruderBox.x * 100}%`,
                      top: `${sentinel.intruderBox.y * 100}%`,
                      width: `${sentinel.intruderBox.w * 100}%`,
                      height: `${sentinel.intruderBox.h * 100}%`,
                    }}
                  >
                    <span className="px-1 bg-red-600 text-white text-[9px] font-mono font-bold">
                      {sentinel.intruderBox.label === 'Stranger' ? 'STRANGER' : 'OTHER PERSON'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Face Recognition Controls, Status & Persisted State */}
          <div className="lg:col-span-5 space-y-4">
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-3">
              <h2 className="text-xs font-bold uppercase font-mono text-white">Live Processing Status</h2>

              <div className="grid grid-cols-2 gap-2.5 font-mono">
                <div className="p-3 rounded-xl bg-black border border-neutral-800">
                  <span className="text-[10px] text-neutral-500 block">TRACKING STATE</span>
                  <div className="flex items-center gap-1.5 mt-1 text-xs font-bold text-white">
                    {sentinel?.trackingStatus === 'intruder' ? (
                      <>
                        <ShieldAlert className="w-4 h-4 text-red-500" />
                        <span className="text-red-400">INTRUDER</span>
                      </>
                    ) : sentinel?.trackingStatus === 'studying' ? (
                      <>
                        <UserCheck className="w-4 h-4 text-emerald-400" />
                        <span className="text-emerald-300">
                          {sentinel?.recognizedUser ? `${ownerName} ✓` : 'STUDYING'}
                        </span>
                      </>
                    ) : (
                      <>
                        <PauseCircle className="w-4 h-4 text-amber-400" />
                        <span className="text-amber-300">OUT OF FRAME</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-black border border-neutral-800">
                  <span className="text-[10px] text-neutral-500 block">PRODUCTIVE TIME</span>
                  <div className="flex items-center gap-1.5 mt-1 text-sm font-bold text-white tabular-nums">
                    <Timer className="w-4 h-4 text-neutral-300" />
                    <span>{formatProductiveTime(sentinel?.productiveSeconds || 0)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Face Recognition ID & /faces/<PersonName>/ Folder Manager */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold uppercase font-mono text-white">
                  <ScanFace className="w-4 h-4 text-neutral-300" />
                  <span>Face Recognition (/faces Folder)</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                    enrolledCount > 0
                      ? 'bg-emerald-950/70 border-emerald-700 text-emerald-300'
                      : 'bg-neutral-900 border-neutral-700 text-neutral-400'
                  }`}
                >
                  {enrolledCount > 0 ? `${enrolledCount} Sample${enrolledCount > 1 ? 's' : ''} Active` : 'Add Photos'}
                </span>
              </div>

              {/* Upload 4-5 photos directly into /faces/<PersonName>/ */}
              <div className="p-2.5 rounded-xl bg-black border border-neutral-800 space-y-2">
                <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
                  <span className="flex items-center gap-1 truncate">
                    <FolderOpen className="w-3 h-3 shrink-0" />
                    <span className="truncate" title={facesDir}>
                      Folder: {facesDir}
                    </span>
                  </span>
                  <button
                    onClick={handleSyncFacesFolder}
                    className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-white flex items-center gap-1 cursor-pointer shrink-0"
                    title="Rescan /faces/<PersonName>/ subfolders"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    <span>Rescan</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    id="sol-face-person-name"
                    name="uploadPersonName"
                    type="text"
                    aria-label="Face folder person name"
                    autoComplete="off"
                    value={uploadPersonName}
                    onChange={(e) => setUploadPersonName(e.target.value)}
                    placeholder="Folder / Person Name (e.g. Pranav)"
                    className="flex-1 px-2.5 py-1 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-white focus:outline-none focus:border-neutral-600"
                  />
                  <label htmlFor="sol-face-upload-input" className="px-2.5 py-1 rounded-lg bg-white text-black text-xs font-bold hover:bg-neutral-200 cursor-pointer flex items-center gap-1 shrink-0">
                    <Upload className="w-3 h-3" />
                    <span>{uploadingFaces ? 'Saving…' : 'Upload 4-5 Photos'}</span>
                    <input
                      id="sol-face-upload-input"
                      name="facePhotos"
                      type="file"
                      accept="image/jpeg,image/png,image/*"
                      multiple
                      disabled={uploadingFaces}
                      onChange={handleUploadFaceFiles}
                      className="hidden"
                    />
                  </label>
                </div>

                {folderPeople.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {folderPeople.map((p) => (
                      <div
                        key={p.name}
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-neutral-900 border border-neutral-700 text-[10px] font-mono text-neutral-200"
                      >
                        <span>
                          {p.name} ({p.count})
                        </span>
                        <button
                          onClick={() => void handleDeleteFolderPerson(p.name)}
                          className="text-neutral-500 hover:text-red-400 cursor-pointer"
                          title={`Delete /faces/${p.name}/`}
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="sol-owner-name-input"
                  name="ownerName"
                  type="text"
                  aria-label="Default owner name"
                  autoComplete="off"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="Default Name"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-black border border-neutral-800 text-xs text-white focus:outline-none focus:border-neutral-600"
                />
                <button
                  onClick={handleEnrollFromLatestFrame}
                  className="px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-white text-xs font-bold cursor-pointer flex items-center gap-1 shrink-0"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Enroll Cam</span>
                </button>
                {enrolledCount > 0 && (
                  <button
                    onClick={handleClearEnrolled}
                    className="p-1.5 rounded-lg bg-neutral-900 hover:bg-red-950 text-neutral-400 hover:text-red-300 border border-neutral-800 cursor-pointer"
                    title="Clear Camera-Enrolled Face ID"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {enrollStatus && <p className="text-[11px] font-mono text-emerald-300">{enrollStatus}</p>}
              <p className="text-[11px] text-neutral-400 leading-snug">
                Drop 4–5 photos in <code className="text-neutral-300">/faces/Pranav/</code> (or upload above). On boot, SOL greets you by folder name immediately!
              </p>
            </div>

            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-3">
              <h2 className="text-xs font-bold uppercase font-mono text-white">Laptop-Persisted Data</h2>
              <div className="space-y-2 text-xs">
                <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
                  <span className="text-[10px] text-neutral-500 font-mono block">REMINDER</span>
                  <span className="text-white font-semibold">{reminder}</span>
                </div>
                {upcoming && (
                  <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
                    <span className="text-[10px] text-neutral-500 font-mono block">UPCOMING TASK</span>
                    <span className="text-white font-semibold">
                      {upcoming.title} • {upcoming.time}
                    </span>
                  </div>
                )}
                <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
                  <span className="text-[10px] text-neutral-500 font-mono block mb-1">
                    TO-DO LIST ({tasks.length})
                  </span>
                  <ul className="space-y-1 text-neutral-300">
                    {tasks.map((t) => (
                      <li key={t.id} className={t.completed ? 'line-through text-neutral-500' : ''}>
                        • {t.title}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Robot Hardware & 2nd Android Controller Bridge Card */}
            <div className="rounded-2xl bg-neutral-950 border border-neutral-800 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-bold uppercase font-mono text-white">
                  <Gamepad2 className="w-4 h-4 text-neutral-300" />
                  <span>Robot Hardware &amp; 2nd Controller</span>
                </div>
                <span className="text-[10px] font-mono text-neutral-400">
                  CAM: {esp32CamOnline ? 'LIVE' : 'WAIT'} • ESP32: {hwClients > 0 || serialConnected ? 'LIVE' : 'STANDBY'} • CTRL: {controllerClients}
                </span>
              </div>

              {/* 2nd Android Controller URL (prefers Public Anywhere URL when active!) */}
              <div className="space-y-1">
                <span className="text-[10px] text-neutral-500 font-mono block">
                  {networkInfo?.publicControllerUrl
                    ? '2ND ANDROID PHONE LINK (ANY NETWORK / 4G / 5G)'
                    : '2ND ANDROID PHONE JOYSTICK LINK (SAME WI-FI)'}
                </span>
                <div className="flex items-center gap-2 bg-black border border-neutral-800 rounded-xl px-2.5 py-1.5">
                  <code className="text-[11px] text-white font-mono flex-1 truncate select-all">
                    {networkInfo?.publicControllerUrl || networkInfo?.controllerUrlHttp || 'http://<LAPTOP_IP>:3000/?mode=controller'}
                  </code>
                  <button
                    onClick={copyControllerUrl}
                    className="px-2 py-0.5 rounded-lg bg-white text-black text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedController ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedController ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              {/* Flash Wizard + USB Web Serial + Firmware Downloads */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setIsFlashGuideOpen(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-400 text-black text-[11px] font-mono font-bold hover:bg-emerald-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>Flash Files &amp; L298N Wiring</span>
                </button>

                {webSerialHardware.isSupported() && (
                  <button
                    onClick={handleConnectUsbSerial}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-bold flex items-center gap-1.5 cursor-pointer ${
                      serialConnected
                        ? 'bg-emerald-950/80 border-emerald-600 text-emerald-300'
                        : 'bg-white text-black border-white hover:bg-neutral-200'
                    }`}
                  >
                    <Usb className="w-3.5 h-3.5" />
                    <span>{serialConnected ? 'Disconnect USB' : 'Connect USB ESP32'}</span>
                  </button>
                )}

                <a
                  href={resolveBackendUrl('/api/hardware/firmware-cam')}
                  download="sol_esp32_cam.ino"
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-[11px] font-mono text-neutral-200 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>ESP32-CAM (.ino)</span>
                </a>

                <a
                  href={resolveBackendUrl('/api/hardware/firmware')}
                  download="sol_robot_esp32.ino"
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-[11px] font-mono text-neutral-200 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>ESP32 Motors (.ino)</span>
                </a>

                <a
                  href={resolveBackendUrl('/api/hardware/flash-script')}
                  download="sol_flash_esp32.bat"
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-amber-700/70 text-[11px] font-mono text-amber-300 flex items-center gap-1"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Flasher (.bat)</span>
                </a>
              </div>

              {/* Optional ESP32-CAM Pull URL & ESP32 HTTP Webhook */}
              <form onSubmit={handleSaveWebhook} className="space-y-1.5">
                <input
                  id="sol-esp32-cam-url"
                  name="esp32CamUrl"
                  type="text"
                  aria-label="Optional ESP32-CAM Snapshot URL"
                  autoComplete="url"
                  value={esp32CamUrl}
                  onChange={(e) => setEsp32CamUrl(e.target.value)}
                  placeholder="Optional ESP32-CAM Snapshot URL (e.g. http://192.168.1.55/capture)"
                  className="w-full px-2.5 py-1 rounded-lg bg-black border border-neutral-800 text-[11px] font-mono text-white focus:outline-none focus:border-neutral-600"
                />
                <div className="flex items-center gap-1.5">
                  <input
                    id="sol-esp32-webhook-url"
                    name="esp32Webhook"
                    type="text"
                    aria-label="Optional ESP32 HTTP Webhook URL"
                    autoComplete="url"
                    value={esp32Webhook}
                    onChange={(e) => setEsp32Webhook(e.target.value)}
                    placeholder="Optional ESP32 HTTP Webhook URL (e.g. http://192.168.1.50/cmd)"
                    className="flex-1 px-2.5 py-1 rounded-lg bg-black border border-neutral-800 text-[11px] font-mono text-white focus:outline-none focus:border-neutral-600"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-[11px] font-mono text-white cursor-pointer"
                  >
                    {webhookSaved ? 'Saved' : 'Save'}
                  </button>
                </div>
              </form>

              {/* Global Speed Percentage Slider + Presets */}
              <div className="p-2.5 rounded-xl bg-black border border-neutral-800 space-y-2">
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-neutral-300 flex items-center gap-1.5 font-bold">
                    <Gauge className="w-3.5 h-3.5 text-cyan-400" />
                    <span>SPEED PERCENTAGE</span>
                  </span>
                  <span className="text-cyan-300 font-bold">
                    {Math.round((hwCommand?.speedScale ?? 0.3) * 100)}%
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="sol-laptop-speed-range"
                    name="laptopSpeedScale"
                    type="range"
                    aria-label="Robot global speed percentage"
                    min={15}
                    max={100}
                    step={5}
                    value={Math.round((hwCommand?.speedScale ?? 0.3) * 100)}
                    onChange={(e) => void handleGlobalSpeedChange(Number(e.target.value))}
                    className="flex-1 min-w-[120px] accent-cyan-400 cursor-pointer"
                  />
                  <div className="flex items-center gap-1">
                    {[20, 25, 30, 50, 75, 100].map((pct) => {
                      const active = Math.round((hwCommand?.speedScale ?? 0.3) * 100) === pct;
                      return (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => void handleGlobalSpeedChange(pct)}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border cursor-pointer ${
                            active
                              ? 'bg-cyan-400 text-black border-cyan-300'
                              : 'bg-neutral-900 border-neutral-700 text-neutral-300 hover:border-white'
                          }`}
                        >
                          {pct}%
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Live Hardware PWM & Laser Telemetry */}
              <div className="grid grid-cols-3 gap-2 font-mono text-[10px]">
                <div className="p-2 rounded-xl bg-black border border-neutral-800">
                  <span className="text-neutral-500 block">DRIVE</span>
                  <span className="text-white font-bold">{hwCommand?.dir || 'STOP'}</span>
                </div>
                <div className="p-2 rounded-xl bg-black border border-neutral-800">
                  <span className="text-neutral-500 block">L / R PWM</span>
                  <span className="text-white font-bold">
                    {hwCommand?.leftMotor ?? 0} / {hwCommand?.rightMotor ?? 0}
                  </span>
                </div>
                <div className="p-2 rounded-xl bg-black border border-neutral-800 flex items-center justify-between">
                  <div>
                    <span className="text-neutral-500 block">LASER</span>
                    <span className={`font-bold ${hwCommand?.laser ? 'text-red-400' : 'text-neutral-400'}`}>
                      {hwCommand?.laser ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <Zap className={`w-3.5 h-3.5 ${hwCommand?.laser ? 'text-red-400' : 'text-neutral-700'}`} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <HardwareFlashModal isOpen={isFlashGuideOpen} onClose={() => setIsFlashGuideOpen(false)} />
    </div>
  );
};
