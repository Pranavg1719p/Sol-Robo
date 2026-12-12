import { OledEyeAnim } from '../types';
import { webSerialHardware } from './webSerialHardware';

let lastPushedKey = '';
let lastPushedAt = 0;

export async function pushOledEyeState(anim: OledEyeAnim, lookX = 0, lookY = 0) {
  const lx = Math.max(-100, Math.min(100, Math.round(lookX)));
  const ly = Math.max(-100, Math.min(100, Math.round(lookY)));
  const key = `${anim}:${lx}:${ly}`;
  const now = Date.now();
  if (key === lastPushedKey && now - lastPushedAt < 220) {
    return;
  }
  lastPushedKey = key;
  lastPushedAt = now;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sol-oled-local', { detail: { anim, lookX: lx, lookY: ly } }));
  }

  if (webSerialHardware.getIsConnected()) {
    void webSerialHardware.sendEye(anim, lx, ly);
  }

  try {
    await fetch('/api/game/eye', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eyeAnim: anim, lookX: lx, lookY: ly }),
    });
  } catch {
    // Non-fatal if offline
  }
}
