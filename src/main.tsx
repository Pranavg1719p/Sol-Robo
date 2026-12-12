import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { installBackendRouting } from './utils/backendConfig';

installBackendRouting();

// Unregister any old dev Service Worker that can stall iOS Standalone PWA camera/mic permissions
if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      regs.forEach((reg) => {
        reg.unregister().catch(() => {});
      });
    })
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(<App />);
