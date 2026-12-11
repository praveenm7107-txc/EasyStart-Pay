import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } from 'firebase/app-check';

// Firebase web config is intentionally public. It does not grant Admin SDK privileges.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyDxfRRHWpmFnMVV-xlGtcRAdhB7dS2d9-g',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'easystart-pay.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'easystart-pay',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'easystart-pay.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '313807341347',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:313807341347:web:255f2d521c5c6bcaffee96',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-EZ9MZDNC0W',
};
export const firebaseApp = initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);
// Only a separately built e2e bundle can use the same-origin emulator proxy.
// Production builds use the supplied Firebase project and cannot enter this branch.
if (import.meta.env.MODE === 'e2e' && import.meta.env.VITE_AUTH_EMULATOR_PROXY === 'true') {
  connectAuthEmulator(auth, window.location.origin, { disableWarnings: true });
}
const appCheckSiteKey = import.meta.env.VITE_APP_CHECK_SITE_KEY?.replace(/^['"]|['"]$/g, '').trim();
export const appCheck = appCheckSiteKey && appCheckSiteKey !== 'true' && appCheckSiteKey !== 'false'
  ? initializeAppCheck(firebaseApp, {
      provider: import.meta.env.VITE_RECAPTCHA_ENTERPRISE === 'true'
        ? new ReCaptchaEnterpriseProvider(appCheckSiteKey)
        : new ReCaptchaV3Provider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    })
  : null;
