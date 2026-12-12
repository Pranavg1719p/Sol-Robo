import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Cpu, Radio, BatteryCharging } from 'lucide-react';
import { HardwareCommand } from '../types';

interface HardwareStatusResponse {
  connectedHardwareClients: number;
  esp32HttpOnline?: boolean;
  lastHttpPollAt?: number;
  esp32HttpIp?: string;
  esp32HttpRssi?: number;
  controllerClients?: number;
  esp32CamOnline?: boolean;
  command: HardwareCommand;
}

interface HostBatteryInfo {
  levelPct: number;
  charging: boolean;
}

function computeRssiScore(rssi: number): number {
  if (!rssi || rssi >= 0) return 0;
  // Map typical -90 dBm .. -30 dBm -> 0 .. 100
  return Math.max(5, Math.min(100, Math.round(((rssi + 90) / 60) * 100)));
}

export const HardwareDiagnostics: React.FC = () => {
  const [status, setStatus] = useState<HardwareStatusResponse | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [avgLatencyMs, setAvgLatencyMs] = useState<number | null>(null);
  const [pollSuccessPct, setPollSuccessPct] = useState<number>(100);
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [hostBattery, setHostBattery] = useState<HostBatteryInfo | null>(null);

  const latencyWindowRef = useRef<number[]>([]);
  const pollResultsRef = useRef<boolean[]>([]);

  // Poll /api/hardware/status and measure round-trip connection latency
  useEffect(() => {
    let active = true;

    const pollStatus = async () => {
      const start = performance.now();
      try {
        const res = await fetch('/api/hardware/status', { cache: 'no-store' });
        const elapsed = Math.max(1, Math.round(performance.now() - start));
        if (!res.ok) throw new Error('HTTP error');
        const data: HardwareStatusResponse = await res.json();
        if (!active) return;

        setStatus(data);
        setLatencyMs(elapsed);

        const nextLat = [...latencyWindowRef.current.slice(-7), elapsed];
        latencyWindowRef.current = nextLat;
        const avg = Math.round(nextLat.reduce((acc, v) => acc + v, 0) / nextLat.length);
        setAvgLatencyMs(avg);

        const nextOk = [...pollResultsRef.current.slice(-9), true];
        pollResultsRef.current = nextOk;
        setPollSuccessPct(Math.round((nextOk.filter(Boolean).length / nextOk.length) * 100));
      } catch {
        if (!active) return;
        const nextOk = [...pollResultsRef.current.slice(-9), false];
        pollResultsRef.current = nextOk;
        setPollSuccessPct(Math.round((nextOk.filter(Boolean).length / nextOk.length) * 100));
      }
    };

    void pollStatus();
    const timer = setInterval(() => {
      void pollStatus();
    }, 1500);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  // Optional real device battery info via Battery Status API when supported
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<any> };
    if (typeof nav.getBattery !== 'function') return;

    let batteryObj: any = null;
    const syncBattery = () => {
      if (!batteryObj) return;
      setHostBattery({
        levelPct: Math.round((batteryObj.level ?? 1) * 100),
        charging: Boolean(batteryObj.charging),
      });
    };

    nav
      .getBattery()
      .then((b) => {
        batteryObj = b;
        syncBattery();
        b.addEventListener?.('levelchange', syncBattery);
        b.addEventListener?.('chargingchange', syncBattery);
      })
      .catch(() => {});

    return () => {
      batteryObj?.removeEventListener?.('levelchange', syncBattery);
      batteryObj?.removeEventListener?.('chargingchange', syncBattery);
    };
  }, []);

  const connectedClients = status?.connectedHardwareClients ?? 0;
  const esp32Linked = connectedClients > 0;
  const rssi = status?.esp32HttpRssi ?? 0;
  const rssiScore = computeRssiScore(rssi);

  const cmd = status?.command;
  const leftPwm = Math.abs(cmd?.leftMotor ?? 0);
  const rightPwm = Math.abs(cmd?.rightMotor ?? 0);
  const leftDir = (cmd?.leftMotor ?? 0) > 18 ? 'FWD' : (cmd?.leftMotor ?? 0) < -18 ? 'REV' : 'IDLE';
  const rightDir = (cmd?.rightMotor ?? 0) > 18 ? 'FWD' : (cmd?.rightMotor ?? 0) < -18 ? 'REV' : 'IDLE';
  const motorsUnderLoad = leftPwm > 18 || rightPwm > 18;
  const laserOn = Boolean(cmd?.laser);

  const heartbeatAgeMs =
    status?.lastHttpPollAt && status.lastHttpPollAt > 0
      ? Math.max(0, Date.now() - status.lastHttpPollAt)
      : null;

  // Motor driver signal integrity derived from real ESP32 RSSI + poll stability + latency
  const latencyScore =
    latencyMs === null ? 0 : latencyMs <= 60 ? 100 : latencyMs <= 160 ? 85 : latencyMs <= 350 ? 65 : 40;
  const signalIntegrityPct = esp32Linked
    ? rssi < 0
      ? Math.round(rssiScore * 0.55 + pollSuccessPct * 0.25 + latencyScore * 0.2)
      : Math.round(pollSuccessPct * 0.65 + latencyScore * 0.35)
    : 0;

  const integrityLabel = !esp32Linked
    ? 'Awaiting ESP32'
    : signalIntegrityPct >= 80
    ? 'Clean'
    : signalIntegrityPct >= 55
    ? 'Fair'
    : 'Weak';

  return (
    <aside
      aria-label="Hardware Diagnostics Overlay"
      className="pointer-events-auto z-20 w-[min(92vw,420px)] bg-neutral-950/92 backdrop-blur-md border border-neutral-800 rounded-xl shadow-2xl text-neutral-200 overflow-hidden"
    >
      {/* Compact Overlay Header Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-neutral-800/80">
        <div className="flex items-center gap-2 min-w-0">
          {esp32Linked && (
            <span
              className="w-2 h-2 rounded-full bg-emerald-400 shrink-0"
              aria-hidden="true"
              title="ESP32 telemetry live"
            />
          )}
          <Cpu className="w-3.5 h-3.5 text-neutral-300 shrink-0" />
          <span className="text-[11px] font-semibold tracking-tight text-white truncate">
            Hardware Diagnostics
          </span>
          <span className="text-[11px] text-neutral-500" aria-hidden="true">
            ·
          </span>
          <span
            className={`text-[11px] font-mono tabular-nums ${
              esp32Linked ? 'text-emerald-400' : 'text-amber-400'
            }`}
          >
            {esp32Linked ? `ESP32 Linked` : 'Standby'}
          </span>
          {latencyMs !== null && (
            <>
              <span className="text-[11px] text-neutral-500" aria-hidden="true">
                ·
              </span>
              <span className="text-[11px] font-mono tabular-nums text-neutral-300">
                {latencyMs} ms
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          className="flex items-center justify-center w-8 h-8 -my-1 -mr-1 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-900 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          aria-expanded={isExpanded}
          title={isExpanded ? 'Collapse hardware overlay' : 'Expand hardware overlay'}
        >
          {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
        </button>
      </div>

      {/* Expanded Diagnostic Metrics */}
      {isExpanded && (
        <div className="px-3 py-2.5 grid grid-cols-3 divide-x divide-neutral-800/80 text-[11px]">
          {/* 1. Connection Latency */}
          <div className="space-y-1 min-w-0 pr-2.5">
            <div className="flex items-center gap-1 text-neutral-400 font-medium">
              <Radio className="w-3 h-3 shrink-0" />
              <span className="truncate">Link Latency</span>
            </div>
            <div className="font-mono tabular-nums text-sm font-semibold text-white">
              {latencyMs !== null ? `${latencyMs} ms` : '—'}
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-400 leading-tight truncate">
              Avg {avgLatencyMs !== null ? `${avgLatencyMs}ms` : '—'} ·{' '}
              {rssi < 0 ? `${rssi} dBm` : esp32Linked ? 'WS Live' : 'No Node'}
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-500 leading-tight truncate">
              {status?.esp32HttpIp
                ? `${status.esp32HttpIp}${heartbeatAgeMs !== null ? ` · ${(heartbeatAgeMs / 1000).toFixed(1)}s` : ''}`
                : `Poll OK ${pollSuccessPct}%`}
            </div>
          </div>

          {/* 2. Battery Levels (3.7V Setup Info) */}
          <div className="space-y-1 min-w-0 px-2.5">
            <div className="flex items-center gap-1 text-neutral-400 font-medium">
              <BatteryCharging className="w-3 h-3 shrink-0" />
              <span className="truncate">3.7V Pack Setup</span>
            </div>
            <div className="font-mono tabular-nums text-sm font-semibold text-white">
              2S · 7.4V
            </div>
            <div className="w-full h-1.5 bg-neutral-900 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  motorsUnderLoad ? 'bg-amber-400 w-4/5' : 'bg-emerald-400 w-full'
                }`}
              />
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-400 leading-tight truncate">
              2×7500mAh {motorsUnderLoad ? 'Load' : 'Ready'}
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-500 leading-tight truncate">
              1×2000mAh Aux{hostBattery ? ` · Host ${hostBattery.levelPct}%` : ''}
            </div>
          </div>

          {/* 3. Motor Driver Signal Integrity */}
          <div className="space-y-1 min-w-0 pl-2.5">
            <div className="text-neutral-400 font-medium truncate">L298N Integrity</div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span
                className={`text-sm font-semibold ${
                  !esp32Linked
                    ? 'text-neutral-400'
                    : signalIntegrityPct >= 80
                    ? 'text-emerald-400'
                    : signalIntegrityPct >= 55
                    ? 'text-amber-400'
                    : 'text-red-400'
                }`}
              >
                {esp32Linked ? `${signalIntegrityPct}%` : '0%'}
              </span>
              <span className="text-[10px] text-neutral-400 truncate">{integrityLabel}</span>
            </div>
            <div className="w-full h-1.5 bg-neutral-900 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  signalIntegrityPct >= 80
                    ? 'bg-emerald-400'
                    : signalIntegrityPct >= 55
                    ? 'bg-amber-400'
                    : 'bg-neutral-700'
                }`}
                style={{ width: `${esp32Linked ? signalIntegrityPct : 0}%` }}
              />
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-400 leading-tight truncate">
              L:{leftPwm}({leftDir}) R:{rightPwm}({rightDir})
            </div>
            <div className="text-[10px] font-mono tabular-nums text-neutral-500 leading-tight truncate">
              Laser {laserOn ? 'ON' : 'OFF'} · {cmd?.source || 'idle'}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
