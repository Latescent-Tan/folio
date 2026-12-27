import './polyfills';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from './theme';
import { initGlass } from './theme/glass';
import { I18nProvider } from './i18n';
import { ViewportLayoutProvider } from './hooks/useViewportLayout';
import { initNativeWindowInsets } from './platform/windowInsets';
import { initNativeStylusBridge } from './platform/stylusBridge';
import { isIOSWeb, registerFolioWorker } from './platform/pwa';
import { initIOSViewport } from './platform/iosViewport';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import './styles/index.css';
import './styles/mobile.css';
import './styles/glass.css';
import App from './App';

initGlass();
initIOSViewport();
initNativeWindowInsets();
initNativeStylusBridge();
void registerFolioWorker();

// iPhone and iPad use the system typeface. Don't make a cross-origin font
// request on iOS or block the initial render on other devices.
if (!isIOSWeb() && navigator.onLine) {
  const font = document.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Google+Sans:wght@400;500;600;700&display=swap';
  document.head.appendChild(font);
}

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
