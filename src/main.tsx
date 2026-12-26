import './polyfills';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from './theme';
import { I18nProvider } from './i18n';
import { ViewportLayoutProvider } from './hooks/useViewportLayout';
import { initNativeWindowInsets } from './platform/windowInsets';
import { initNativeStylusBridge } from './platform/stylusBridge';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './styles/index.css';
import App from './App';

initNativeWindowInsets();
initNativeStylusBridge();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewportLayoutProvider>
      <ThemeProvider>
        <I18nProvider>
          <AppErrorBoundary>
            <App />
          </AppErrorBoundary>
        </I18nProvider>
      </ThemeProvider>
    </ViewportLayoutProvider>
  </StrictMode>,
);
