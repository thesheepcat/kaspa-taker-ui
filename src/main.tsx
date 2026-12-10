import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import wasmUrl from '@/wasm/kaspa/kaspa_bg.wasm?url';
import { loadKaspa } from '@/core/wasm';
import App from '@/App';
import './index.css';

const root = createRoot(document.getElementById('root')!);

loadKaspa(wasmUrl).then(
  () =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  (error: unknown) => root.render(<p role="alert">The Kaspa library could not be loaded: {String(error)}</p>),
);
