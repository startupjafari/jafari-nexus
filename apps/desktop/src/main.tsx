import './boot';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { applyInitialAppearance } from './app/appearance';
import { applyPlatformAttributes } from './app/platform';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/index.css';

// Before the first frame: CSS keyed on `data-os`, `data-theme` and
// `data-density` must not flicker. The theme and density come from the last
// run (or the OS on a first start) until the settings arrive over IPC.
applyPlatformAttributes();
applyInitialAppearance();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
