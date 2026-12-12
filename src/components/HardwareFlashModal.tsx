import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  Cpu,
  Camera,
  Zap,
  Usb,
  Wifi,
  Check,
  Terminal,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  OctagonX,
  Wrench,
  Gauge,
} from 'lucide-react';
import { webSerialHardware } from '../utils/webSerialHardware';
import { resolveBackendUrl } from '../utils/backendConfig';

interface HardwareFlashModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const SPEED_PRESETS = [20, 25, 30, 50, 75, 100];

function sanitizeHostAndPort(raw: string): { host: string; port?: string; tls?: boolean } {
  let trimmed = raw.trim();
  let tls: boolean | undefined;
  if (/^(https:\/\/|wss:\/\/)/i.test(trimmed)) tls = true;
  else if (/^(http:\/\/|ws:\/\/)/i.test(trimmed)) tls = false;

  trimmed = trimmed.replace(/^(https?:\/\/|wss?:\/\/)+/i, '');
  trimmed = trimmed.split('/')[0] || '';
  let port: string | undefined;
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    const maybePort = trimmed.slice(colonIdx + 1).replace(/\D/g, '');
    if (maybePort) port = maybePort;
    trimmed = trimmed.slice(0, colonIdx);
  }
  return { host: trimmed.trim(), port, tls };
}

export const HardwareFlashModal: React.FC<HardwareFlashModalProps> = ({ isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<'flash' | 'wiring' | 'test'>('flash');
  const [ssid, setSsid] = useState('');
  const [wifiPass, setWifiPass] = useState('');
  const [serverHost, setServerHost] = useState('192.168.1.7');
  const [serverPort, setServerPort] = useState('3000');
  const [useTls, setUseTls] = useState(false);

  const [lanIp, setLanIp] = useState('192.168.1.7');
  const [publicHost, setPublicHost] = useState('');

  const [serialConnected, setSerialConnected] = useState(webSerialHardware.getIsConnected());
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [serialLogs, setSerialLogs] = useState<string[]>([]);
  const [laserTestOn, setLaserTestOn] = useState(false);
  const [speedPct, setSpeedPct] = useState<number>(30);

  useEffect(() => {
    if (!isOpen) return;
    setSerialConnected(webSerialHardware.getIsConnected());

    const unsub = webSerialHardware.onLog((line) => {
      setSerialLogs((prev) => [...prev.slice(-11), line]);
    });

    fetch('/api/network-info')
      .then((r) => r.json())
      .then((info) => {
        const firstIp = Array.isArray(info?.ips) && info.ips.length > 0 ? info.ips[0] : '192.168.1.7';
        setLanIp(firstIp);

        let detectedPublicHost = '';
        if (info?.publicUrl) {
          try {
            const u = new URL(info.publicUrl);
            detectedPublicHost = u.hostname;
            setPublicHost(detectedPublicHost);
          } catch {
            // Ignore malformed URL
          }
        }

        if (info?.isCloudHosted && detectedPublicHost) {
          setServerHost(detectedPublicHost);
          setServerPort('443');
          setUseTls(true);
        } else {
          setServerHost(firstIp);
          setServerPort(String(info?.httpPort || 3000));
          setUseTls(false);
        }
      })
      .catch(() => {});

    fetch('/api/hardware/status')
      .then((r) => r.json())
      .then((data) => {
        if (data?.command) {
          if (typeof data.command.laser === 'boolean') {
            setLaserTestOn(data.command.laser);
          }
          if (typeof data.command.speedScale === 'number') {
            setSpeedPct(Math.max(15, Math.min(100, Math.round(data.command.speedScale * 100))));
          }
        }
      })
      .catch(() => {});

    return unsub;
  }, [isOpen]);

  if (!isOpen) return null;

  const cleanHost = sanitizeHostAndPort(serverHost).host || lanIp;

  const buildQuery = (board: 'esp32' | 'cam') => {
    const q = new URLSearchParams();
    q.set('board', board);
    if (ssid.trim()) q.set('ssid', ssid.trim());
    if (wifiPass) q.set('pass', wifiPass);
    if (cleanHost) q.set('host', cleanHost);
    if (serverPort.trim()) q.set('port', serverPort.trim());
    q.set('wss', useTls ? '1' : '0');
    return q.toString();
  };

  const applyModePreset = (mode: 'lan' | 'public') => {
    if (mode === 'lan') {
      setServerHost(lanIp);
      setServerPort('3000');
      setUseTls(false);
    } else if (publicHost) {
      setServerHost(sanitizeHostAndPort(publicHost).host);
      setServerPort('443');
      setUseTls(true);
    }
  };

  const handleHostChange = (val: string) => {
    if (/^(https?:\/\/|wss?:\/\/)/i.test(val.trim()) || val.includes('/')) {
      const parsed = sanitizeHostAndPort(val);
      setServerHost(parsed.host);
      if (parsed.port) {
        setServerPort(parsed.port);
      } else if (parsed.tls === true) {
        setServerPort('443');
      } else if (parsed.tls === false) {
        setServerPort('3000');
      }
      if (parsed.tls !== undefined) {
        setUseTls(parsed.tls);
      }
    } else {
      setServerHost(val);
    }
  };

  const handleConnectSerial = async () => {
    if (serialConnected) {
      await webSerialHardware.disconnect();
      setSerialConnected(false);
      setStatusMsg('USB Serial disconnected.');
    } else {
      const ok = await webSerialHardware.connect();
      setSerialConnected(ok);
      setStatusMsg(ok ? 'USB Serial Connected (115200 baud)!' : 'Could not open COM port.');
    }
  };

  const pushWifiConfig = async (targetHost: string, targetPort: number, targetTls: boolean, label: string) => {
    if (!serialConnected) {
      setStatusMsg('Connect ESP32 via USB COM Port first.');
      return;
    }
    const cleanSsid = ssid.trim();
    if (!cleanSsid) {
      setStatusMsg('Enter your Wi-Fi Name (SSID) in Tab 1 first.');
      return;
    }
    const cleanH = sanitizeHostAndPort(targetHost).host || lanIp;
    const cmd = `WIFI:${cleanSsid}|${wifiPass}|${cleanH}|${targetPort}|${targetTls ? 1 : 0}`;
    const ok = await webSerialHardware.sendRawLine(cmd);
    if (ok) {
      setStatusMsg(`Saved ${label} (${cleanSsid} -> ${cleanH}:${targetPort})! Rebooting & checking STATUS...`);
      setTimeout(() => {
        if (webSerialHardware.getIsConnected()) {
          void webSerialHardware.sendRawLine('STATUS');
        }
      }, 3600);
    } else {
      setStatusMsg('USB write failed. Reconnect COM port and retry.');
    }
  };

  const handlePushWifiOverUsb = async () => {
    const portNum = parseInt(serverPort || (useTls ? '443' : '3000'), 10) || (useTls ? 443 : 3000);
    await pushWifiConfig(cleanHost, portNum, useTls, 'Tab-1 Wi-Fi & Host');
  };

  const handleSpeedChange = async (nextPct: number) => {
    const clamped = Math.max(15, Math.min(100, Math.round(nextPct)));
    setSpeedPct(clamped);
    const scale = clamped / 100;
    if (serialConnected) {
      await webSerialHardware.setSpeedPct(clamped);
    }
    fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speedScale: scale, source: 'controller' }),
    }).catch(() => {});
    setStatusMsg(
      clamped <= 30
        ? `Speed set to ${clamped}% (auto-balance: 20% start/stop -> ${clamped}% after 3s continuous move).`
        : `Speed set to ${clamped}% (soft-starts at ${Math.round(clamped * 0.65)}% -> ${clamped}% ceiling).`
    );
  };

  const sendTestMove = async (
    dir: 'FORWARD' | 'BACKWARD' | 'LEFT' | 'RIGHT' | 'STOP',
    left: number,
    right: number,
    laser = laserTestOn
  ) => {
    const payload = {
      dir,
      leftMotor: left,
      rightMotor: right,
      laser,
      pan: 90,
      tilt: 90,
      speedScale: speedPct / 100,
      source: 'controller' as const,
      raghavMode: false,
    };

    try {
      const resp = await fetch('/api/hardware/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      const governed = typeof data?.leftMotor === 'number' ? data : (data?.command || payload);
      if (serialConnected) {
        await webSerialHardware.sendCommand(governed);
      }
      if (dir === 'STOP') {
        setStatusMsg(laser ? 'Motors stopped (Laser stays ON).' : 'Motors stopped.');
      } else {
        setStatusMsg(`${dir} active @ ${speedPct}% speed (PWM L=${governed.leftMotor}, R=${governed.rightMotor}).`);
      }
    } catch {
      if (serialConnected) {
        await webSerialHardware.sendCommand(payload);
      }
    }
  };

  const handleToggleLaser = async () => {
    const next = !laserTestOn;
    setLaserTestOn(next);
    if (serialConnected) {
      await webSerialHardware.setLaser(next);
    }
    await sendTestMove('STOP', 0, 0, next);
    setStatusMsg(next ? 'Laser ON (GPIO 4 = HIGH).' : 'Laser OFF (GPIO 4 = LOW).');
  };

  const triggerRaghavSlowMoBench = async () => {
    if (serialConnected) {
      await webSerialHardware.setSpeedPct(speedPct);
      await webSerialHardware.sendRawLine('RAGHAV:0');
    }
    setStatusMsg(`Raghav Slow-Mo fluid motor ramp + OLED dance ACTIVE @ ${speedPct}% speed! Click STOP anytime.`);
    fetch('/api/hardware/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dir: 'STOP',
        leftMotor: 0,
        rightMotor: 0,
        laser: laserTestOn,
        pan: 90,
        tilt: 90,
        speedScale: speedPct / 100,
        eyeAnim: 'dance',
        source: 'dance',
        raghavMode: true,
        raghavPhaseMs: 0,
      }),
    }).catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 font-sans safe-left safe-right safe-top safe-bottom">
      <div className="w-full max-w-3xl max-h-[92vh] bg-neutral-950 border border-neutral-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-neutral-100">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-neutral-800 bg-black">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider font-mono text-white">
                ESP32 &amp; L298N Hardware Console (v5.0 Zero-Reconfig mDNS)
              </h2>
              <p className="text-[10px] text-neutral-400 font-mono">
                Auto-discovers sol-robot.local on Windows &amp; Linux + 20kHz PWM + GPIO 14 Lock + GPIO 4 Laser + Cut-to-Cut OLED
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-neutral-800 bg-neutral-900/40 text-xs overflow-x-auto">
          <button
            onClick={() => setActiveTab('flash')}
            className={`px-3 py-1.5 rounded-lg font-mono font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'flash' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>1. Flash Files (.ino / .bat)</span>
          </button>
          <button
            onClick={() => setActiveTab('wiring')}
            className={`px-3 py-1.5 rounded-lg font-mono font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'wiring' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>2. Hardware Wiring Pinout</span>
          </button>
          <button
            onClick={() => setActiveTab('test')}
            className={`px-3 py-1.5 rounded-lg font-mono font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'test' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>3. USB Push &amp; Motor Test</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
          {activeTab === 'flash' && (
            <div className="space-y-4">
              {/* Wi-Fi & Server Pre-fill Form */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-bold text-white flex items-center gap-1.5">
                    <Wifi className="w-4 h-4 text-emerald-400" />
                    <span>Pre-Fill Your Wi-Fi &amp; Laptop Server Into Code</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyModePreset('lan')}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                        !useTls ? 'bg-white text-black border-white font-bold' : 'border-neutral-700 text-neutral-300'
                      }`}
                    >
                      Same Wi-Fi ({lanIp}:3000)
                    </button>
                    {publicHost && (
                      <button
                        type="button"
                        onClick={() => applyModePreset('public')}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                          useTls ? 'bg-emerald-400 text-black border-emerald-400 font-bold' : 'border-neutral-700 text-neutral-300'
                        }`}
                      >
                        Tunnel Host (443)
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    id="sol-hw-wifi-ssid"
                    name="wifiSsid"
                    type="text"
                    aria-label="Wi-Fi SSID"
                    autoComplete="off"
                    value={ssid}
                    onChange={(e) => setSsid(e.target.value)}
                    placeholder="Wi-Fi Name (2.4 GHz SSID)"
                    className="px-2.5 py-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-white focus:outline-none focus:border-white"
                  />
                  <input
                    id="sol-hw-wifi-pass"
                    name="wifiPass"
                    type="password"
                    aria-label="Wi-Fi Password"
                    autoComplete="new-password"
                    value={wifiPass}
                    onChange={(e) => setWifiPass(e.target.value)}
                    placeholder="Wi-Fi Password"
                    className="px-2.5 py-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs text-white focus:outline-none focus:border-white"
                  />
                  <input
                    id="sol-hw-server-host"
                    name="serverHost"
                    type="text"
                    aria-label="Server hostname"
                    autoComplete="off"
                    value={serverHost}
                    onChange={(e) => handleHostChange(e.target.value)}
                    onBlur={() => setServerHost(cleanHost)}
                    placeholder="Hostname only (NO https:// — e.g. 192.168.1.7)"
                    className="px-2.5 py-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      id="sol-hw-server-port"
                      name="serverPort"
                      type="text"
                      aria-label="Server port"
                      autoComplete="off"
                      value={serverPort}
                      onChange={(e) => setServerPort(e.target.value.replace(/\D/g, ''))}
                      placeholder="Port (3000 or 443)"
                      className="w-28 px-2.5 py-2 rounded-lg bg-neutral-950 border border-neutral-800 text-xs font-mono text-white focus:outline-none focus:border-white"
                    />
                    <label htmlFor="sol-hw-use-tls" className="flex items-center gap-1.5 text-[11px] font-mono text-neutral-300 cursor-pointer">
                      <input
                        id="sol-hw-use-tls"
                        name="useTls"
                        type="checkbox"
                        checked={useTls}
                        onChange={(e) => {
                          setUseTls(e.target.checked);
                          if (e.target.checked && serverPort === '3000') setServerPort('443');
                          if (!e.target.checked && serverPort === '443') setServerPort('3000');
                        }}
                      />
                      <span>HTTPS/TLS (Tunnel)</span>
                    </label>
                  </div>
                </div>
                <p className="text-[10px] font-mono text-neutral-400">
                  Target URL Preview:{' '}
                  <span className="text-emerald-300">
                    {useTls ? 'https://' : 'http://'}
                    {cleanHost}:{serverPort || (useTls ? '443' : '3000')}
                  </span>{' '}
                  (For best speed on <span className="text-white">{ssid || 'your 2.4 GHz Wi-Fi'}</span>, use <span className="text-white">Same Wi-Fi ({lanIp}:3000)</span>!)
                </p>
              </div>

              {/* 3 Download Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <a
                  href={resolveBackendUrl(`/api/hardware/firmware?${buildQuery('esp32')}`)}
                  download="sol_robot_esp32.ino"
                  className="p-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/60 flex flex-col justify-between gap-2 transition-all sm:col-span-1"
                >
                  <div className="flex items-center gap-2 text-white font-bold font-mono">
                    <Cpu className="w-4 h-4 shrink-0" />
                    <span>ESP32 Motors + OLED</span>
                  </div>
                  <p className="text-[11px] text-neutral-300 leading-snug">
                    v5.0: Auto-discovers sol-robot.local on any Windows/Linux laptop + 20kHz PWM, GPIO 14 lock, Laser, Cut-to-Cut OLED.
                  </p>
                  <span className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white text-black font-bold text-[11px]">
                    <Download className="w-3.5 h-3.5" />
                    <span>sol_robot_esp32.ino</span>
                  </span>
                </a>

                <a
                  href={resolveBackendUrl('/api/hardware/flash-script')}
                  download="sol_flash_esp32.bat"
                  className="p-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-amber-600/60 flex flex-col justify-between gap-2 transition-all"
                >
                  <div className="flex items-center gap-2 text-amber-300 font-bold font-mono">
                    <Zap className="w-4 h-4 shrink-0" />
                    <span>1-Click Flasher (.bat)</span>
                  </div>
                  <p className="text-[11px] text-neutral-300 leading-snug">
                    Auto-installs Arduino CLI + ESP32 core, builds <code>.bin</code> flash image &amp; uploads on Windows!
                  </p>
                  <span className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-400 text-black font-bold text-[11px]">
                    <Download className="w-3.5 h-3.5" />
                    <span>sol_flash_esp32.bat</span>
                  </span>
                </a>

                <a
                  href={resolveBackendUrl(`/api/hardware/firmware-cam?${buildQuery('cam')}`)}
                  download="sol_esp32_cam.ino"
                  className="p-3.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 flex flex-col justify-between gap-2 transition-all"
                >
                  <div className="flex items-center gap-2 text-neutral-300 font-bold font-mono">
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>Optional: ESP32-CAM</span>
                  </div>
                  <p className="text-[11px] text-neutral-400 leading-snug">
                    Optional standalone camera module firmware (leave unused when using iPhone/Phone Cam).
                  </p>
                  <span className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-800 text-neutral-200 font-bold text-[11px]">
                    <Download className="w-3.5 h-3.5" />
                    <span>sol_esp32_cam.ino</span>
                  </span>
                </a>
              </div>

              {/* Step by step flashing instructions */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-2 text-[11px] text-neutral-300">
                <div className="font-bold text-white font-mono">HOW TO FLASH ESP32 DEVKIT ONCE (NO RE-CODING LATER):</div>
                <ol className="list-decimal pl-4 space-y-1.5">
                  <li>
                    Flash v5.0 <code className="text-white">sol_robot_esp32.ino</code> once — it automatically resolves <code className="text-emerald-300">sol-robot.local:3000</code> on whichever Windows or Linux laptop runs <code className="text-white">start-windows.bat</code> / <code className="text-white">./start-linux.sh</code>.
                  </li>
                  <li>
                    Open <code className="text-white">sol_robot_esp32.ino</code> in Arduino IDE (Board: <code className="text-white">ESP32 Dev Module</code>, Speed: <code className="text-white">115200</code>) and click <strong className="text-white">Upload</strong> (or run <code className="text-amber-300">sol_flash_esp32.bat</code>).
                  </li>
                  <li>
                    After flashing, open <strong className="text-white">Tab 3 (USB Push &amp; Motor Test)</strong> → click <strong className="text-white">Connect USB COM Port</strong> → verify <code className="text-emerald-300">Linked=1 HTTP=200</code> BEFORE unplugging USB!
                  </li>
                </ol>
              </div>
            </div>
          )}

          {activeTab === 'wiring' && (
            <div className="space-y-3">
              {/* ESP32 DevKit + Red L298N */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-2">
                <h3 className="font-bold text-white font-mono text-xs flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
                  1. ESP32 DevKit ↔ Red L298N / Gold-P169 Motor Driver ↔ Motors &amp; Laser
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-[11px] border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-800 text-neutral-400">
                        <th className="py-1.5 pr-3">Red L298N / Part</th>
                        <th className="py-1.5 pr-3">ESP32 Pin</th>
                        <th className="py-1.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-900 text-neutral-200">
                      <tr>
                        <td className="py-1.5 pr-3 text-amber-300">ENA &amp; ENB Caps</td>
                        <td className="py-1.5 pr-3 font-bold">Keep Both Caps ON</td>
                        <td className="py-1.5 text-neutral-400">4-wire PWM runs directly on IN1–IN4 (no extra wires needed)</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3">IN1 / IN2 (Left Motor)</td>
                        <td className="py-1.5 pr-3 font-bold">GPIO 25 / GPIO 26</td>
                        <td className="py-1.5 text-neutral-400">Left motor connected to OUT1–OUT2</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3">IN3 / IN4 (Right Motor)</td>
                        <td className="py-1.5 pr-3 font-bold">GPIO 27 / GPIO 14</td>
                        <td className="py-1.5 text-neutral-400">v4.5 locks GPIO 14 LOW on line 1 of boot so Right Motor never self-spins</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 text-red-400">Laser Diode (+ / S) / (-)</td>
                        <td className="py-1.5 pr-3 font-bold">GPIO 4 / GND</td>
                        <td className="py-1.5 text-neutral-400">2-pin: Red(+)→GPIO 4, Black(-)→GND. 3-pin KY-008: S→GPIO 4, Mid→3.3V/5V, (-)→GND</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 text-purple-300">0.96&quot; OLED Eye (0x3C)</td>
                        <td className="py-1.5 pr-3 font-bold">SDA=21 / SCL=22</td>
                        <td className="py-1.5 text-neutral-400">VCC→3.3V, GND→GND (Cut-to-Cut 128×64, zero external libraries)</td>
                      </tr>
                      <tr>
                        <td className="py-1.5 pr-3 text-emerald-300">Battery-Only (USB Off!)</td>
                        <td className="py-1.5 pr-3 font-bold">L298N 5V → VIN + GND</td>
                        <td className="py-1.5 text-neutral-400">CRITICAL: Connect L298N 5V→ESP32 VIN (or 5V USB power bank) + Common GND between battery/L298N/ESP32!</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-1.5 text-[11px] text-neutral-300">
                <div className="font-bold text-amber-300 font-mono">WHY RIGHT MOTOR SPUN OR BOARD DIED ON USB UNPLUG:</div>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    <strong className="text-white">Common Ground + VIN Power:</strong> Without connecting L298N <code className="text-white">5V → ESP32 VIN</code> and sharing <code className="text-white">GND</code>, unplugging USB leaves the ESP32 unpowered or floating GPIO 14 (<code className="text-white">IN4</code>) HIGH — making only the Right Motor spin!
                  </li>
                  <li>
                    <strong className="text-white">Same-Wi-Fi LAN Link:</strong> Plug your laptop &amp; ESP32 on <code className="text-emerald-300">{ssid || 'your 2.4 GHz Wi-Fi'}</code> and push <code className="text-emerald-300">{lanIp}:3000</code> (HTTP) so unplugging USB keeps Wi-Fi linked seamlessly on battery!
                  </li>
                </ul>
              </div>
            </div>
          )}

          {activeTab === 'test' && (
            <div className="space-y-4">
              {/* USB Web Serial Card */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-white font-mono text-xs">USB Web Serial Direct Link (No Re-Flash Needed!)</h3>
                    <p className="text-[11px] text-neutral-400">
                      Plug ESP32 into Laptop Chrome/Edge via USB to push clean Wi-Fi/Host settings &amp; verify HTTP=200 before unplugging.
                    </p>
                  </div>
                  {webSerialHardware.isSupported() ? (
                    <button
                      type="button"
                      onClick={handleConnectSerial}
                      className={`px-3 py-1.5 rounded-lg font-mono font-bold text-xs flex items-center gap-1.5 cursor-pointer ${
                        serialConnected
                          ? 'bg-emerald-950 border border-emerald-500 text-emerald-300'
                          : 'bg-white text-black'
                      }`}
                    >
                      <Usb className="w-3.5 h-3.5" />
                      <span>{serialConnected ? 'USB Connected (Disconnect)' : 'Connect USB COM Port'}</span>
                    </button>
                  ) : (
                    <span className="text-[11px] font-mono text-amber-400">
                      Open Laptop Chrome/Edge for USB Serial
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-neutral-900">
                  <button
                    type="button"
                    onClick={() => void pushWifiConfig(lanIp, 3000, false, 'Same-Wi-Fi LAN')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-400 text-black font-bold text-xs flex items-center gap-1.5 cursor-pointer hover:bg-emerald-300"
                  >
                    <Wifi className="w-3.5 h-3.5" />
                    <span>1-Click Push Same-Wi-Fi ({lanIp}:3000)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handlePushWifiOverUsb}
                    className="px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-neutral-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer hover:bg-neutral-800"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Save Tab-1 Config ({cleanHost})</span>
                  </button>
                  {serialConnected && (
                    <>
                      <button
                        type="button"
                        onClick={() => void webSerialHardware.sendRawLine('STATUS')}
                        className="px-2.5 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-neutral-200 font-mono text-[11px] cursor-pointer hover:bg-neutral-800"
                      >
                        Check Status
                      </button>
                      <button
                        type="button"
                        onClick={() => void webSerialHardware.sendRawLine('TEST')}
                        className="px-2.5 py-1.5 rounded-lg bg-amber-400 text-black font-mono font-bold text-[11px] cursor-pointer hover:bg-amber-300"
                      >
                        Run 2s Bench TEST
                      </button>
                      <button
                        type="button"
                        onClick={() => void webSerialHardware.sendRawLine('TEST_OLED')}
                        className="px-2.5 py-1.5 rounded-lg bg-cyan-400 text-black font-mono font-bold text-[11px] cursor-pointer hover:bg-cyan-300"
                      >
                        Test 0.96&quot; OLED
                      </button>
                    </>
                  )}
                </div>

                {statusMsg && (
                  <div className="px-2.5 py-1.5 rounded-lg bg-emerald-950/40 border border-emerald-800/70 text-[11px] font-mono text-emerald-300">
                    {statusMsg}
                  </div>
                )}

                {serialLogs.length > 0 && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-mono text-neutral-500">
                      <span>LIVE SERIAL MONITOR (115200 BAUD)</span>
                      <button
                        type="button"
                        onClick={() => setSerialLogs([])}
                        className="text-neutral-400 hover:text-white cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                    <div className="p-2.5 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-[10px] text-emerald-300 space-y-0.5 max-h-32 overflow-y-auto">
                      {serialLogs.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* 1 Global Speed Percentage Control */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-white font-mono text-xs">
                    <Gauge className="w-4 h-4 text-cyan-400" />
                    <span>Robot Motor Speed Percentage: {speedPct}%</span>
                  </div>
                  <span className="text-[10px] font-mono text-neutral-400">
                    {speedPct <= 30
                      ? 'Balance-Safe: starts/stops @ 20%, rises to ' + speedPct + '% after 3s move'
                      : 'Custom Cap: soft-starts @ ' + Math.round(speedPct * 0.65) + '% -> ' + speedPct + '% ceiling'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    id="sol-hw-speed-range"
                    name="speedPct"
                    type="range"
                    aria-label="Robot motor speed percentage"
                    min={15}
                    max={100}
                    step={5}
                    value={speedPct}
                    onChange={(e) => void handleSpeedChange(Number(e.target.value))}
                    className="flex-1 min-w-[160px] accent-cyan-400 cursor-pointer"
                  />
                  <div className="flex items-center gap-1">
                    {SPEED_PRESETS.map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => void handleSpeedChange(pct)}
                        className={`px-2 py-1 rounded-md text-[10px] font-mono font-bold border cursor-pointer ${
                          speedPct === pct
                            ? 'bg-cyan-400 text-black border-cyan-300'
                            : 'bg-neutral-900 border-neutral-700 text-neutral-300 hover:border-white'
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bench Motor & Laser Test */}
              <div className="p-3.5 rounded-xl bg-black border border-neutral-800 space-y-2.5">
                <div className="font-bold text-white font-mono text-xs">
                  Bench Motor &amp; Laser Test (Synced Over Wi-Fi + USB Serial)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void sendTestMove('FORWARD', 200, 200)}
                    className="px-3 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 font-mono text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    <span>Forward</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendTestMove('BACKWARD', -200, -200)}
                    className="px-3 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 font-mono text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>Backward</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendTestMove('LEFT', -200, 200)}
                    className="px-3 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 font-mono text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Spin Left</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendTestMove('RIGHT', 200, -200)}
                    className="px-3 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 font-mono text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Spin Right</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerRaghavSlowMoBench()}
                    className="px-3 py-2 rounded-lg bg-violet-950/80 hover:bg-violet-900 border border-violet-500/70 font-mono text-xs text-violet-200 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <span>Raghav Slow-Mo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendTestMove('STOP', 0, 0, laserTestOn)}
                    className="px-3 py-2 rounded-lg bg-red-950/80 hover:bg-red-900 border border-red-700 font-mono text-xs text-red-200 flex items-center gap-1 cursor-pointer"
                  >
                    <OctagonX className="w-3.5 h-3.5" />
                    <span>STOP Motors</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleLaser()}
                    className={`px-3 py-2 rounded-lg border font-mono text-xs flex items-center gap-1 cursor-pointer ${
                      laserTestOn
                        ? 'bg-red-600 border-red-400 text-white font-bold'
                        : 'bg-neutral-900 border-neutral-700 text-neutral-200 hover:border-red-400'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{laserTestOn ? 'Laser: ON' : 'Laser: OFF'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

