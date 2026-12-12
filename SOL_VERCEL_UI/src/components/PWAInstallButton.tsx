import React, { useState } from 'react';
import { Download, Smartphone, ShieldCheck, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  return (
    <>
      <button
        onClick={() => {
          if (isInstallable) {
            install();
          } else {
            setShowGuide(true);
          }
        }}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-white bg-neutral-900 hover:bg-neutral-800 border border-neutral-600 hover:border-white transition-all active:scale-95 glow-silver cursor-pointer shrink-0"
        title="Install SOL as a Free Standalone App"
      >
        <Download className="w-3.5 h-3.5 text-white" />
        <span className="text-[11px] font-semibold">{isIOS ? 'Get App' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4">
          <div className="w-full max-w-md rounded-2xl bg-neutral-950 border border-neutral-700 p-5 shadow-2xl glow-silver space-y-3 text-neutral-200">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-white" />
                <h3 className="text-sm font-bold text-white uppercase tracking-wider font-mono">
                  Install SOL as a Free App
                </h3>
              </div>
              <button
                onClick={() => setShowGuide(false)}
                className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-neutral-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2.5 text-xs leading-relaxed">
                <p className="text-neutral-300">
                  Run SOL as a full-screen standalone iPhone app with Camera, Mic, and Face Recognition backed by your Laptop — 100% free, no App Store needed:
                </p>

                <div className="p-3 rounded-xl bg-black border border-neutral-800 space-y-2">
                  <div className="font-semibold text-white">1. Trust Laptop HTTPS (Recommended for Standalone PWA)</div>
                  <p className="text-[11px] text-neutral-400">
                    Tap below to download your Laptop Server certificate, then install it in{' '}
                    <strong className="text-neutral-200">iPhone Settings → Profile Downloaded</strong> and enable it in{' '}
                    <strong className="text-neutral-200">Settings → General → About → Certificate Trust Settings</strong>.
                  </p>
                  <a
                    href="/api/sol-cert.cer"
                    download="sol-laptop-server.cer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-white text-[11px] font-semibold"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Download Laptop Trust Profile</span>
                  </a>
                </div>

                <div className="p-3 rounded-xl bg-black border border-neutral-800 space-y-1.5">
                  <div className="font-semibold text-white">2. Add SOL to iPhone Home Screen</div>
                  <p className="text-[11px] text-neutral-300">
                    • Open this link in <strong>Safari</strong> (not Chrome, since iOS requires Safari to install Home Screen apps).<br />
                    • Tap the <strong>Share</strong> icon (square with arrow) at the bottom/top toolbar.<br />
                    • Scroll down and tap <strong>Add to Home Screen</strong> → <strong>Add</strong>.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2 text-xs text-neutral-300 leading-relaxed">
                <p>
                  To install SOL as a standalone desktop/mobile app:
                </p>
                <div className="p-3 rounded-xl bg-black border border-neutral-800 space-y-1 text-[11px]">
                  <p>• In <strong>Chrome / Edge</strong>: Click the install icon in the right side of the address bar, or open menu (⋮) → <strong>Install SOL</strong>.</p>
                  <p>• On <strong>iPhone Safari</strong>: Tap <strong>Share → Add to Home Screen</strong>.</p>
                </div>
              </div>
            )}

            <button
              onClick={() => setShowGuide(false)}
              className="w-full py-2 rounded-xl bg-white text-black font-bold text-xs hover:bg-neutral-200 active:scale-98 transition-all cursor-pointer"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
};
