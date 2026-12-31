import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getConfig, type Result } from './api';
import { SignIn } from './sign-in';
import { Talk } from './talk';
import type { DeviceConfig } from './types';

function App() {
  const [config, setConfig] = useState<Result<DeviceConfig> | null>(null);
  const load = useCallback(() => void getConfig().then(setConfig), []);
  useEffect(load, [load]);

  if (!config) return null;
  if (config.ok) return <Talk initial={config.data} />;
  if (config.code === 'UNAUTHENTICATED') return <SignIn done={load} />;
  // Signing in again would not help a server that is not answering.
  return (
    <main className="v-signin">
      <h1>Not available right now</h1>
      <p role="alert">{config.message}</p>
      <button type="button" className="v-button" onClick={load}>Try again</button>
    </main>
  );
}

createRoot(document.getElementById('app')!).render(<App />);
