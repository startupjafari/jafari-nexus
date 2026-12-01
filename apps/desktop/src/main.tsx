import './boot';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/App';
import { applyPlatformAttributes } from './app/platform';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/index.css';

// Before the first frame: CSS keyed on `data-os` must not flicker.
applyPlatformAttributes();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
