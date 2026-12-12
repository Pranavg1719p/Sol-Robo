import React, { useEffect, useState } from 'react';
import {
  X,
  Laptop,
  Wifi,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Copy,
  Check,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  clearBackendBaseUrl,
  getBackendBaseUrl,
  isHostedUiOnlyOrigin,
  setBackendBaseUrl,
  testBackendConnection,
} from '../utils/backendConfig';

interface BackendConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const BackendConnectModal: React.FC<BackendConnectModalProps> = ({ isOpen, onClose }) => {
  const [inputUrl, setInputUrl] = useState(() => getBackendBaseUrl());
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [info, setInfo] = useState<{
    platform?: string;
    mdnsHost?: string;
    ips?: string[];
    publicUrl?: string | null;
    esp32Online?: boolean;
    geminiConfigured?: boolean;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const saved = getBackendBaseUrl();
    setInputUrl(saved);
    if (saved) {
      void handleTest(saved, false);
    } else if (!isHostedUiOnlyOrigin()) {
      void handleTest(window.location.origin, false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const isVercelSite = typeof window !== 'undefined' && window.location.protocol === 'https:' && isHostedUiOnlyOrigin();

  const handleTest = async (urlToTest: string, saveOnSuccess = true) => {
    setTesting(true);
    setStatusMsg(null);
    const res = await testBackendConnection(urlToTest);
    setTesting(false);

    if (res.ok) {
      if (saveOnSuccess) {
        setBackendBaseUrl(res.normalizedUrl);
        setInputUrl(res.normalizedUrl);
      }
      setInfo(res.networkInfo || null);
      setStatusMsg({
        ok: true,
        text: `Connected to ${res.networkInfo?.platform || 'Laptop'} backend in ${res.latencyMs ?? 0}ms`,
      });
    } else {
      setInfo(null);
      setStatusMsg({
        ok: false,
        text: res.error || 'Could not reach laptop backend.',
      });
    }
  };

  const handleResetToSameOrigin = () => {
    clearBackendBaseUrl();
    setInputUrl('');
    setInfo(null);
    setStatusMsg({ ok: true, text: 'Cleared custom URL — using current origin.' });
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const activeBackend = getBackendBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
  const controllerShareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=controller${
          getBackendBaseUrl() ? `&backend=${encodeURIComponent(getBackendBaseUrl())}` : ''
        }`
      : '';

  return (
    <div className="fixed inset-0 z-[80] bg-black/90 backdrop-blur-md flex items-center justify-center p-3 font-sans safe-left safe-right safe-top safe-bottom">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto bg-neutral-950 border border-neutral-800 rounded-2xl shadow-2xl p-4 sm:p-5 space-y-4 text-neutral-100">
        <div className="flex items-center justify-between border-b border-neutral-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-white text-black flex items-center justify-center">
              <Laptop className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white uppercase tracking-wider font-mono">
                Laptop Backend Link (Windows / Linux)
              </h2>
              <p className="text-[11px] text-neutral-400">
                Fixed Vercel UI • Swap any laptop OS without re-coding your ESP32
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Input Box */}
        <div className="space-y-2">
          <label htmlFor="sol-backend-url-input" className="block text-[11px] font-mono font-bold text-neutral-300 uppercase">
            Active Laptop Backend URL
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="sol-backend-url-input"
              name="backendUrl"
              type="text"
              autoComplete="url"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              placeholder={isVercelSite ? 'https://xxxx.trycloudflare.com' : 'http://localhost:3000'}
              className="flex-1 px-3 py-2.5 rounded-xl bg-black border border-neutral-700 text-xs font-mono text-white focus:outline-none focus:border-white"
            />
            <button
              onClick={() => void handleTest(inputUrl, true)}
              disabled={testing}
              className="px-4 py-2.5 rounded-xl bg-white hover:bg-neutral-200 text-black text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
              <span>{testing ? 'Connecting...' : 'Test & Connect'}</span>
            </button>
          </div>

          {getBackendBaseUrl() && (
            <div className="flex items-center justify-between text-[11px] text-neutral-400 font-mono">
              <span className="truncate">Saved: {getBackendBaseUrl()}</span>
              <button
                onClick={handleResetToSameOrigin}
                className="text-neutral-400 hover:text-white flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </div>
          )}

          {statusMsg && (
            <div
              className={`p-2.5 rounded-xl border text-xs flex items-start gap-2 ${
                statusMsg.ok
                  ? 'bg-emerald-950/60 border-emerald-700 text-emerald-200'
                  : 'bg-red-950/60 border-red-800 text-red-200'
              }`}
            >
              {statusMsg.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              )}
              <span>{statusMsg.text}</span>
            </div>
          )}
        </div>

        {/* Live Telemetry if Connected */}
        {info && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
            <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
              <span className="text-neutral-500 block">LAPTOP OS</span>
              <span className="text-white font-bold uppercase">{info.platform || 'Node'}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
              <span className="text-neutral-500 block">ESP32 mDNS</span>
              <span className="text-emerald-300 font-bold truncate block">{info.mdnsHost || 'sol-robot.local'}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
              <span className="text-neutral-500 block">ESP32 ROBOT</span>
              <span className={`font-bold ${info.esp32Online ? 'text-emerald-400' : 'text-amber-300'}`}>
                {info.esp32Online ? 'ONLINE' : 'STANDBY'}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-black border border-neutral-800">
              <span className="text-neutral-500 block">GEMINI AI</span>
              <span className={`font-bold ${info.geminiConfigured ? 'text-emerald-400' : 'text-red-400'}`}>
                {info.geminiConfigured ? 'READY' : 'NO API KEY'}
              </span>
            </div>
          </div>
        )}

        {/* Linked Controller URL */}
        {activeBackend && (
          <div className="p-3 rounded-xl bg-black border border-neutral-800 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono text-neutral-300">
              <span className="flex items-center gap-1.5 font-bold">
                <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                <span>2nd Phone Controller Link (Pre-Linked to Laptop)</span>
              </span>
              <button
                onClick={() => copyText('ctrl', controllerShareUrl)}
                className="px-2 py-0.5 rounded bg-white text-black text-[10px] font-bold flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'ctrl' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'ctrl' ? 'Copied' : 'Copy Link'}</span>
              </button>
            </div>
            <code className="block text-[10px] font-mono text-neutral-400 truncate">{controllerShareUrl}</code>
          </div>
        )}

        {/* Cross-platform quick start */}
        <div className="p-3 rounded-xl bg-black border border-neutral-800 space-y-2 text-[11px]">
          <div className="flex items-center gap-1.5 font-mono font-bold text-white">
            <Terminal className="w-3.5 h-3.5 text-neutral-300" />
            <span>HOW TO RUN ON ANY LAPTOP (ZERO ESP32 RE-CODING)</span>
          </div>
          <ul className="space-y-1.5 text-neutral-300 leading-relaxed">
            <li>
              <strong className="text-white">Windows:</strong> Double-click <code className="text-emerald-300">start-windows.bat</code> inside the SOL folder.
            </li>
            <li>
              <strong className="text-white">Linux:</strong> Run <code className="text-emerald-300">chmod +x start-linux.sh &amp;&amp; ./start-linux.sh</code> in the SOL folder.
            </li>
            <li>
              <strong className="text-white">ESP32 Auto-Link:</strong> Firmware v5.0 automatically finds{' '}
              <code className="text-emerald-300">sol-robot.local:3000</code> on whichever Windows or Linux laptop is running!
            </li>
            {isVercelSite && (
              <li className="text-amber-300">
                <strong>Vercel HTTPS Note:</strong> Paste the <code className="text-white">https://...trycloudflare.com</code> link printed in your laptop terminal above.
              </li>
            )}
          </ul>
        </div>
      </div>
    </div>
  );
};
