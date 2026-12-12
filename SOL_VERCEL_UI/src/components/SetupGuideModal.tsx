import React, { useState, useEffect } from 'react';
import { X, Key, Smartphone, Shield, Monitor, CheckCircle, AlertTriangle, Sparkles } from 'lucide-react';
import { speechRecognizer, voiceController } from '../utils/speech';
import { resolveBackendUrl } from '../utils/backendConfig';

interface SetupGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  isConfigured: boolean;
}

export const SetupGuideModal: React.FC<SetupGuideModalProps> = ({
  isOpen,
  onClose,
  selectedModel,
  onSelectModel,
  isConfigured,
}) => {
  const [activeTab, setActiveTab] = useState<'ai_works' | 'windows' | 'iphone' | 'model' | 'security'>('ai_works');
  const [iphoneHttpsUrl, setIphoneHttpsUrl] = useState<string>('https://<YOUR_LAPTOP_IP>:3443');

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/network-info')
      .then((r) => r.json())
      .then((data) => {
        if (data?.iphoneUrlHttps) {
          setIphoneHttpsUrl(data.iphoneUrlHttps);
        }
      })
      .catch(() => {});
  }, [isOpen]);

  // Hands-free voice close when viewing the Guide modal
  useEffect(() => {
    if (!isOpen || !speechRecognizer.isSupported()) return;
    speechRecognizer.setWakeWordActive(false);
    speechRecognizer.setCallbacks((transcript, isFinal) => {
      if (!isFinal) return;
      const lower = transcript.toLowerCase();
      if (lower.includes('close') || lower.includes('band karo') || lower.includes('done') || lower.includes('back') || lower.includes('exit')) {
        voiceController.speak('Guide band kar raha hoon.');
        onClose();
      }
    });
    speechRecognizer.start(true);
    return () => {
      speechRecognizer.stop();
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 animate-fade-in safe-left safe-right safe-top safe-bottom">
      <div className="relative w-full max-w-2xl max-h-[92vh] bg-neutral-950 rounded-2xl border border-white/20 flex flex-col shadow-2xl overflow-hidden text-neutral-200">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-neutral-900/50">
          <div className="flex items-center gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-white glow-silver" />
            <h2 className="text-sm font-bold text-white tracking-wider uppercase font-mono">
              SOL Companion — Intelligence & Setup Guide
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-neutral-800 transition-all cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 px-4 py-2 bg-neutral-900/30 border-b border-white/10 overflow-x-auto text-xs">
          <button
            onClick={() => setActiveTab('ai_works')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'ai_works' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-inherit" />
            How AI Works & Features
          </button>
          <button
            onClick={() => setActiveTab('windows')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'windows' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Monitor className="w-3.5 h-3.5" />
            Windows Setup
          </button>
          <button
            onClick={() => setActiveTab('iphone')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'iphone' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            iPhone & HTTPS
          </button>
          <button
            onClick={() => setActiveTab('model')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'model' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Key className="w-3.5 h-3.5" />
            Gemini Model
          </button>
          <button
            onClick={() => setActiveTab('security')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'security' ? 'bg-white text-black font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            Security & Quotas
          </button>
        </div>

        {/* Tab Content */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs leading-relaxed max-h-[60vh]">
          {activeTab === 'ai_works' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-neutral-900/80 border border-white/20 space-y-2">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-white glow-silver animate-ping" />
                  How SOL's AI Answers & Interacts With You
                </h3>
                <p className="text-neutral-300">
                  SOL uses a dual-engine architecture designed for instantaneous voice actions and deep AI reasoning:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
                  <div className="p-2.5 rounded-lg bg-black border border-neutral-800">
                    <span className="text-white font-bold block mb-1">1. Fast Local Action Parser (&lt;10ms)</span>
                    <span className="text-neutral-400">
                      When you speak commands like <em>"Add task Study"</em>, <em>"Complete task"</em>, <em>"Set upcoming"</em>, or <em>"Change reminder"</em>, SOL executes them locally with zero lag.
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black border border-neutral-800">
                    <span className="text-white font-bold block mb-1">2. Sub-Second Multi-API Streaming</span>
                    <span className="text-neutral-400">
                      Queries stream live via Gemini 4 Hydrogen, Gemini 3.5 Flash Lite, Groq, and xAI Grok, piping clauses straight into the unified voice in under a second.
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black border border-neutral-800">
                    <span className="text-white font-bold block mb-1">3. Bunty Voice Engine &amp; Live Mic</span>
                    <span className="text-neutral-400">
                      SOL speaks using ElevenLabs&apos; punchy Hindi/Hinglish Bunty voice (or Gemini Flash TTS Bunty style automatically if no ElevenLabs key is set), with parallel clause prefetching.
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-black border border-neutral-800">
                    <span className="text-white font-bold block mb-1">4. Laptop Face Recognition Sentinel</span>
                    <span className="text-neutral-400">
                      Enroll your Face ID once on your laptop. Unrecognized strangers trigger red camera zoom + &quot;Jaldi waha se hato!&quot; on iPhone while Productive Time tracks only you.
                    </span>
                  </div>
                </div>
              </div>

              {/* All AI Features in SOL */}
              <div className="p-3.5 rounded-xl bg-neutral-900/80 border border-neutral-800 space-y-2.5">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-white glow-svg-subtle" />
                  Built-in AI Companion Features
                </h3>
                <ul className="space-y-2 text-neutral-300 text-[11px]">
                  <li className="flex items-start gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-white font-mono font-bold text-[10px]">FACE ID</span>
                    <span><strong>Face Recognition:</strong> Tap <em>Enroll</em> on the Sentinel cam box so SOL learns your face on the laptop server. Strangers trigger alert even alone!</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-white font-mono font-bold text-[10px]">FREE APP</span>
                    <span><strong>Installable PWA:</strong> Tap <em>Get App / Install App</em> in the top bar (or Share → Add to Home Screen in iOS Safari) for a full-screen standalone app.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-white font-mono font-bold text-[10px]">VISION</span>
                    <span><strong>&quot;What is this have a look&quot;:</strong> Say or tap the camera icon in SOL assistant to let SOL analyze physical notes or objects.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-neutral-800 text-white font-mono font-bold text-[10px]">AI VOICE</span>
                    <span><strong>Chrome &amp; iOS Proof Voice:</strong> Works cleanly even in standalone PWA and iOS WebKit with auto-silence send.</span>
                  </li>
                </ul>
              </div>
            </div>
          )}
          {activeTab === 'windows' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10">
                <h3 className="font-semibold text-white mb-1.5 flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white flex items-center justify-center text-[10px] font-mono">1</span>
                  Configure GEMINI_API_KEY
                </h3>
                <p className="text-neutral-300 mb-2">
                  In your project root, open the <code className="text-white bg-black/60 px-1 py-0.5 rounded">.env</code> file (or create one by copying <code className="text-white bg-black/60 px-1 py-0.5 rounded">.env.example</code>) and paste your Google AI Studio key:
                </p>
                <pre className="p-2.5 bg-black rounded-lg border border-neutral-800 font-mono text-[11px] text-neutral-300 overflow-x-auto select-all">
                  GEMINI_API_KEY=&quot;YOUR_GEMINI_API_KEY&quot;
                </pre>
                <p className="text-[11px] text-neutral-400 mt-1.5">
                  Alternatively in Windows PowerShell: <code className="text-white">$env:GEMINI_API_KEY="your_key"</code>
                </p>
              </div>

              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10">
                <h3 className="font-semibold text-white mb-1.5 flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white flex items-center justify-center text-[10px] font-mono">2</span>
                  Start the Full-Stack Server
                </h3>
                <p className="text-neutral-300 mb-2">
                  In Command Prompt or PowerShell, install dependencies and launch the dev server:
                </p>
                <pre className="p-2.5 bg-black rounded-lg border border-neutral-800 font-mono text-[11px] text-neutral-300 overflow-x-auto select-all">
                  npm install{'\n'}npm run dev
                </pre>
                <p className="text-[11px] text-neutral-400 mt-1">
                  The server binds to <code className="text-white">0.0.0.0:3000</code> so your local network devices can connect.
                </p>
              </div>

              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10">
                <h3 className="font-semibold text-white mb-1.5 flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white flex items-center justify-center text-[10px] font-mono">3</span>
                  Find Windows Local IP Address
                </h3>
                <p className="text-neutral-300 mb-2">
                  Open PowerShell and run <code className="text-white bg-black px-1 py-0.5 rounded">ipconfig</code>. Look for the IPv4 Address (e.g., <code className="text-white">192.168.1.45</code>).
                </p>
              </div>
            </div>
          )}

          {activeTab === 'iphone' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10">
                <h3 className="font-semibold text-white mb-1 flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-white/10 text-white flex items-center justify-center text-[10px] font-mono">1</span>
                  Connect iPhone 11 to Laptop Server (HTTPS Built-In)
                </h3>
                <p className="text-neutral-300">
                  Your Laptop Server automatically runs a local HTTPS endpoint on port <code className="text-white">3443</code> so iPhone Safari enables Camera & Microphone directly over Wi-Fi:
                </p>
                <div className="p-2 bg-black rounded-lg border border-neutral-800 font-mono text-center my-2 text-white font-semibold select-all">
                  {iphoneHttpsUrl}
                </div>
                <p className="text-[11px] text-neutral-300">
                  1. Open that link in <strong>Safari</strong> on iPhone 11 → <em>Show Details → Visit this website</em>.<br />
                  2. For full standalone App mode (no Safari bar), tap{' '}
                  <a href={resolveBackendUrl('/api/sol-cert.cer')} className="text-white underline font-semibold">
                    Download Laptop Certificate
                  </a>{' '}
                  → iPhone Settings → Install Profile → <em>General → About → Certificate Trust Settings</em> → toggle ON.<br />
                  3. Tap <strong>Share → Add to Home Screen</strong> to install SOL 100% free!
                </p>
              </div>

              <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-600/30 text-amber-200">
                <h3 className="font-semibold text-amber-100 mb-1 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  Alternative: External HTTPS Tunnel (If Outside Home Wi-Fi)
                </h3>
                <p className="text-[11px] text-neutral-300 mb-2">
                  If your iPhone and Windows laptop are not on the same Wi-Fi, or if your Windows firewall blocks port 3443, run:
                </p>
                <ul className="list-disc pl-4 space-y-1 text-[11px] text-neutral-400">
                  <li>
                    <strong className="text-neutral-200">Ngrok Tunnel:</strong> Run <code className="text-white">npx ngrok http 3000</code> on the laptop to get a public <code className="text-white">https://xxxx.ngrok-free.app</code> link.
                  </li>
                  <li>
                    <strong className="text-neutral-200">Laptop Silent Monitor:</strong> On the laptop browser, open <code className="text-white">http://localhost:3000/?mode=laptop</code> to watch live incoming iPhone camera stats silently.
                  </li>
                </ul>
              </div>
            </div>
          )}

          {activeTab === 'model' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-semibold text-white">Active Gemini Model</span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-mono ${isConfigured ? 'bg-emerald-950 text-emerald-300 border border-emerald-800' : 'bg-red-950 text-red-300 border border-red-800'}`}>
                    {isConfigured ? 'KEY DETECTED' : 'KEY MISSING'}
                  </span>
                </div>
                <p className="text-neutral-300 mb-3 text-[11px]">
                  SOL uses Gemini models on the backend. If a specific model is discontinued (e.g. older 2.5 or 1.5 versions), select an active model below:
                </p>

                <div className="space-y-2">
                  {[
                    {
                      id: 'gemini-4-hydrogen',
                      name: 'Gemini 4 Hydrogen (Fast Multimodal, Recommended)',
                      desc: 'Fast multimodal reasoning, accurate object finding, and crisp Hindi voice responses.',
                    },
                    {
                      id: 'gemini-3.5-flash-lite',
                      name: 'Gemini 3.5 Flash Lite (Sub-Second Vision & Voice)',
                      desc: 'Ultra-low-latency model for rapid voice streaming and quick vision checks.',
                    },
                  ].map((m) => (
                    <button
                      type="button"
                      key={m.id}
                      onClick={() => onSelectModel(m.id)}
                      className={`w-full text-left block p-2.5 rounded-xl border cursor-pointer transition-all ${
                        selectedModel === m.id
                          ? 'bg-white/10 border-white text-white shadow-sm'
                          : 'bg-neutral-900/40 border-neutral-800 text-neutral-400 hover:border-neutral-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-white text-xs">{m.name}</span>
                        {selectedModel === m.id && <CheckCircle className="w-3.5 h-3.5 text-white" />}
                      </div>
                      <p className="text-[11px] text-neutral-400 mt-0.5">{m.desc}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'security' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-neutral-900/60 border border-white/10 space-y-2">
                <h3 className="font-semibold text-white flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-white" />
                  End-to-End Vault Encryption &amp; Multi-API Key Rotation
                </h3>
                <p className="text-neutral-300 text-[11px]">
                  1. <strong className="text-white">Encrypted Laptop Vault (AES-256-GCM):</strong> Face ID descriptors, tunnel tokens, and your study schedule are encrypted on disk inside <code className="text-white">data/sol-state.json</code>.
                </p>
                <p className="text-neutral-300 text-[11px]">
                  2. <strong className="text-white">Backend-Only Keys &amp; Automatic Failover:</strong> Add multiple keys in <code className="text-white">.env</code> (<code className="text-white">GEMINI_API_KEYS</code>, <code className="text-white">GROK_API_KEY</code>, <code className="text-white">GROQ_API_KEY</code>). The server automatically rotates healthy keys on 429/503 without exposing secrets to the browser.
                </p>
                <p className="text-neutral-300 text-[11px]">
                  3. <strong className="text-white">Rate Limiting &amp; Security Headers:</strong> Built-in per-IP throttling and hardened HTTP headers protect your laptop server when exposed over a public tunnel.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/10 bg-neutral-900/50 flex justify-between items-center text-xs">
          <span className="text-[11px] text-neutral-400">
            Model: <strong className="text-white font-mono">{selectedModel}</strong>
          </span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-white text-black font-semibold hover:bg-neutral-200 transition-all active:scale-95 text-xs"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
