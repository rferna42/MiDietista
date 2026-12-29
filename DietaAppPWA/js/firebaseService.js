/**
 * Servicio Firebase desacoplado (lazy-loaded desde CDN oficial solo si el usuario
 * configura sus credenciales web de Firebase en Ajustes).
 * Mantiene la PWA 100% local-first y sin dependencias de build.
 */

const FIREBASE_VERSION = "11.0.2";

export class FirebaseService {
  static app = null;
  static auth = null;
  static db = null;
  static modules = null;

  static parseConfig(configJSON) {
    const raw = String(configJSON || "").trim();
    if (!raw) return null;
    try {
      const cfg = JSON.parse(raw);
      return cfg && cfg.apiKey && cfg.projectId ? cfg : null;
    } catch {
      return null;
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
    if (this.app && this.auth && this.db) {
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

    return { app: this.app, auth: this.auth, db: this.db, modules: this.modules };
  }

  static async ensureSignedIn(settings) {
    const { auth, modules } = await this.init(settings);
    if (auth.currentUser) return auth.currentUser;
    const cred = await modules.authMod.signInAnonymously(auth);
    return cred.user;
  }

  static async pushSnapshot({ settings, profile, checkIns, latestPlan, customBaseCalories }) {
    const user = await this.ensureSignedIn(settings);
    const { db, modules } = await this.init(settings);
    const { doc, setDoc } = modules.dbMod;

    await setDoc(
      doc(db, "users", user.uid),
      {
        profile: profile ? profile.toJSON() : null,
        checkIns: checkIns.map((c) => c.toJSON()),
        latestPlan: latestPlan ? latestPlan.toJSON() : null,
        customBaseCalories: customBaseCalories ?? null,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    return { uid: user.uid, syncedAt: new Date().toISOString() };
  }
}
