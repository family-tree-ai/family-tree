import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AuthGate } from './components/AuthGate';
import { CLOUD } from './lib/supabase';
import { registerServiceWorker } from './lib/pwa';
import { applyTheme, initialTheme } from './lib/theme';
import './styles.css';
import './material.css';

applyTheme(initialTheme());
registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {CLOUD ? <AuthGate>{(cloud) => <App key={cloud.profile.user_id} cloud={cloud} />}</AuthGate> : <App />}
  </StrictMode>,
);
