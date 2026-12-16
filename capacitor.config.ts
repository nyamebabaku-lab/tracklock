// One Android app: TrackLock Pro (com.tracklock.app) — owner dashboard + "Protect this phone".
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.tracklock.app',
  appName: 'TrackLock Pro',
  webDir: 'build/app',
  android: { path: 'android', backgroundColor: '#0b1220' },
  plugins: {
    SplashScreen: { launchShowDuration: 900, launchAutoHide: true, backgroundColor: '#0b1220', showSpinner: false },
    StatusBar: { backgroundColor: '#0b1220', style: 'DARK' },
  },
};

export default config;
