import { createRoot } from 'react-dom/client';
import '@fontsource-variable/outfit';
import './styles/app.css';
import { App } from './App.tsx';

createRoot(document.getElementById('root')!).render(<App />);

// Offline support when running as an installed web app (not needed inside the desktop app).
if (location.protocol.startsWith('http') && import.meta.env.PROD) {
  import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {});
}
