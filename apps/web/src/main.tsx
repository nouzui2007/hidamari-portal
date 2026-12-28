import { createClient } from '@supabase/supabase-js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const root = createRoot(document.getElementById('root')!);

root.render(
  <StrictMode>
    {url && anonKey ? (
      <App client={createClient(url, anonKey)} />
    ) : (
      <main className="card">
        <p role="alert">接続先が設定されていません。VITE_SUPABASE_URL と VITE_SUPABASE_ANON_KEY を設定してください。</p>
      </main>
    )}
  </StrictMode>,
);
