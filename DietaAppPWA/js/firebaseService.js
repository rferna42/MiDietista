/**
 * Servicio Firebase para MiDietista PWA (patrón equivalente a MiCartera):
 * - Auth con Email y Contraseña (registro, inicio de sesión, recuperación y cierre)
 * - Sincronización en tiempo real con Firestore (users/{uid}/appData/midietista)
 * - Lazy-load desde CDN oficial sin dependencias de build
 */

const FIREBASE_VERSION = "11.0.2";

export const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyA3t7NTxGD70p7cWoCoythgjmfaGQjKAbw",
  authDomain: "midietista-e5740.firebaseapp.com",
  projectId: "midietista-e5740",
  storageBucket: "midietista-e5740.firebasestorage.app",
  messagingSenderId: "268099510175",
  appId: "1:268099510175:web:5b73bdc4caabf24882a7aa",
  measurementId: "G-E3002V4F6S",
};

export class FirebaseService {
  static app = null;
  static auth = null;
  static db = null;
  static modules = null;
  static activeConfigKey = "";
  static unsubscribeSnapshot = null;

  static parseConfig(configJSON) {
    const raw = String(configJSON || "").trim();
    if (!raw) return DEFAULT_FIREBASE_CONFIG;
    try {
      const cfg = JSON.parse(raw);
      return cfg && cfg.apiKey && cfg.projectId ? cfg : DEFAULT_FIREBASE_CONFIG;
    } catch {
      return DEFAULT_FIREBASE_CONFIG;
    }
  }

  static isConfigured(settings = {}) {
    return Boolean(this.parseConfig(settings.firebaseConfigJSON));
  }

  static async init(settings = {}) {
    const config = this.parseConfig(settings.firebaseConfigJSON);
    if (!config) {
      throw new Error("Configuración de Firebase no válida o vacía.");
    }

    const configKey = `${config.projectId}:${config.appId || config.apiKey}`;
    if (this.app && this.auth && this.db && this.activeConfigKey === configKey) {
      return { app: this.app, auth: this.auth, db: this.db, modules: this.modules };
    }

    const [appMod, authMod, dbMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-firestore.js`),
    ]);

    this.modules = { appMod, authMod, dbMod };
    this.app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(config);
    this.auth = authMod.getAuth(this.app);
    this.db = dbMod.getFirestore(this.app);
    this.activeConfigKey = configKey;

    return { app: this.app, auth: this.auth, db: this.db, modules: this.modules };
  }

  static getCurrentUser() {
    return this.auth ? this.auth.currentUser : null;
  }

  static stateDocRef(uid) {
    const { doc } = this.modules.dbMod;
    return doc(this.db, "users", uid, "appData", "midietista");
  }

  static async onAuthChange(settings, cb) {
    const { auth, modules } = await this.init(settings);
    return modules.authMod.onAuthStateChanged(auth, cb);
  }

  static async signIn(settings, email, password) {
    const { auth, modules } = await this.init(settings);
    const cred = await modules.authMod.signInWithEmailAndPassword(auth, email, password);
    return cred.user;
  }

  static async signUp(settings, email, password) {
    const { auth, modules } = await this.init(settings);
    const cred = await modules.authMod.createUserWithEmailAndPassword(auth, email, password);
    return cred.user;
  }

  static async signInWithGoogle(settings) {
    const { auth, modules } = await this.init(settings);
    const provider = new modules.authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });

    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const isStandalone =
      window.navigator.standalone === true ||
      window.matchMedia?.("(display-mode: standalone)").matches;

    if (isIOS && isStandalone) {
      await modules.authMod.signInWithRedirect(auth, provider);
      return null;
    }

    try {
      const cred = await modules.authMod.signInWithPopup(auth, provider);
      return cred.user;
    } catch (err) {
      if (err?.code === "auth/popup-blocked") {
        await modules.authMod.signInWithRedirect(auth, provider);
        return null;
      }
      throw err;
    }
  }

  static async handleRedirectResult(settings) {
    const { auth, modules } = await this.init(settings);
    const cred = await modules.authMod.getRedirectResult(auth);
    return cred ? cred.user : null;
  }

  static async resetPassword(settings, email) {
    const { auth, modules } = await this.init(settings);
    await modules.authMod.sendPasswordResetEmail(auth, email);
  }

  static async signOut() {
    this.unsubscribe();
    if (this.auth && this.modules) {
      await this.modules.authMod.signOut(this.auth);
    }
  }

  static unsubscribe() {
    if (this.unsubscribeSnapshot) {
      this.unsubscribeSnapshot();
      this.unsubscribeSnapshot = null;
    }
  }

  static async loadState(settings, uid) {
    if (!uid) return null;
    const { modules } = await this.init(settings);
    const snap = await modules.dbMod.getDoc(this.stateDocRef(uid));
    return snap.exists() ? snap.data() : null;
  }

  static async saveState(settings, uid, snapshot) {
    if (!uid) return null;
    const { modules } = await this.init(settings);
    const payload = JSON.parse(JSON.stringify(snapshot));
    payload.updatedAt = new Date().toISOString();
    await modules.dbMod.setDoc(this.stateDocRef(uid), payload, { merge: false });
    return { uid, syncedAt: payload.updatedAt };
  }

  static async subscribeState(settings, uid, onRemoteState) {
    this.unsubscribe();
    if (!uid) return () => {};
    const { modules } = await this.init(settings);
    this.unsubscribeSnapshot = modules.dbMod.onSnapshot(
      this.stateDocRef(uid),
      (snap) => {
        if (!snap.exists()) return;
        if (snap.metadata && snap.metadata.hasPendingWrites) return;
        onRemoteState(snap.data());
      },
      (err) => {
        console.warn("Firestore snapshot error:", err);
      }
    );
    return this.unsubscribeSnapshot;
  }

  /**
   * Compatibilidad con el botón manual de sincronización.
   */
  static async pushSnapshot({ settings, uid, snapshot }) {
    let targetUid = uid || this.getCurrentUser()?.uid;
    if (!targetUid) {
      const { auth, modules } = await this.init(settings);
      const cred = await modules.authMod.signInAnonymously(auth);
      targetUid = cred.user.uid;
    }
    return this.saveState(settings, targetUid, snapshot);
  }
}
