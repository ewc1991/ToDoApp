import { initializeApp } from 'firebase/app';
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence,
} from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

const app = initializeApp(firebaseConfig);

// Signing in checks the account online first, and nothing shows until it answers
// or gives up, which takes 30 seconds on a stalled connection. Giving up sooner
// keeps the user signed in and shows what is saved on the device.
const ACCOUNT_CHECK = /accounts:lookup|securetoken\.googleapis\.com/;
if (typeof window !== 'undefined' && window.fetch && AbortSignal.timeout) {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => (ACCOUNT_CHECK.test(String(input?.url ?? input)) && !init?.signal
    ? realFetch(input, { ...init, signal: AbortSignal.timeout(8000) })
    : realFetch(input, init));
}

// Not getAuth(): that adds the Google pop-up sign-in helper, unused here, and on
// a phone every launch waits for its script to download.
export const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
});

// Offline persistence: writes survive browser close, no data loss.
// Multi-tab manager: without it, only the first tab holding the IndexedDB
// lock gets live data — a second open tab (phone + desktop, or two desktop
// tabs) sees its collections come back empty until the other tab is closed
// or the page is hard-refreshed. Sharing the cache across tabs fixes that.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
