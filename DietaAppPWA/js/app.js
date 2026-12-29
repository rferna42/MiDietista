import {
  ActivityLevel,
  BodyCheckIn,
  Goal,
  MealType,
  Sex,
  UserProfile,
} from "./models.js";
import { NutritionCalculator } from "./nutritionCalculator.js";
import { GeminiService } from "./geminiService.js";
import { FirebaseService } from "./firebaseService.js";
import { Storage } from "./storage.js";
import { getWorkoutForDate } from "./workouts.js";
import { getMealMacroEquivalents } from "./macroEquivalents.js";

const MEAL_LABELS = Object.freeze({
  [MealType.BREAKFAST]: "Desayuno",
  [MealType.MID_MORNING_SNACK]: "Almuerzo",
  [MealType.LUNCH]: "Comida",
  [MealType.AFTERNOON_SNACK]: "Merienda",
  [MealType.DINNER]: "Cena",
});

const GOAL_LABELS = Object.freeze({
  [Goal.LOSE_WEIGHT]: "Perder peso",
  [Goal.MAINTAIN]: "Mantener",
  [Goal.GAIN_MUSCLE]: "Ganar músculo",
});

const ACTIVITY_LABELS = Object.freeze({
  [ActivityLevel.SEDENTARY]: "Sedentario",
  [ActivityLevel.LIGHT]: "Ligero (1-3 días)",
  [ActivityLevel.MODERATE]: "Moderado (3-5 días)",
  [ActivityLevel.ACTIVE]: "Activo (6-7 días)",
});

const WEEK_DAYS = [
  { id: 1, label: "L" },
  { id: 2, label: "M" },
  { id: 3, label: "X" },
  { id: 4, label: "J" },
  { id: 5, label: "V" },
  { id: 6, label: "S" },
  { id: 7, label: "D" },
];

const DEFAULT_WELCOME_MESSAGE = {
  role: "assistant",
  text: "Hola, soy tu asistente de MiDietista. Configura tu API key o proxy de Gemini en Ajustes (⚙️) para recibir respuestas personalizadas con tu contexto diario.",
};

const appEl = document.getElementById("app");
const tabBarEl = document.getElementById("tab-bar");
const sheetBackdropEl = document.getElementById("sheet-backdrop");
const sheetContentEl = document.getElementById("sheet-content");
const sheetCloseEl = document.getElementById("sheet-close");

const state = {
  view: "welcome", // "welcome" | "onboarding" | "main"
  tab: "today",
  onboardingStep: 1,
  onboardingError: "",
  onboardingDraft: {
    name: "",
    birthDate: "1995-06-15",
    sex: Sex.MALE,
    heightCm: 175,
    weightKg: 75,
    waistCm: 84,
    chestCm: "",
    neckCm: "",
    hipCm: "",
    quadsCm: "",
    bicepsCm: "",
    goal: Goal.LOSE_WEIGHT,
    activityLevel: ActivityLevel.LIGHT,
    trainingDaysList: [1, 3, 5],
    allergiesText: "",
  },
  showCheckInForm: false,
  checkInError: "",
  confirmingReset: false,
  chatSending: false,
  chatError: "",
  chatMessages: (() => {
    const saved = Storage.getChatHistory();
    return saved.length ? saved : [DEFAULT_WELCOME_MESSAGE];
  })(),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function parseOptionalNumber(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseAllergies(text) {
  return String(text ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function formatDateShort(date) {
  return new Intl.DateTimeFormat("es-ES", {
    day: "numeric",
    month: "short",
  }).format(date);
}

function getOrCreateTodayPlan() {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();
  if (!profile || !latestCheckIn) return null;

  let plan = Storage.getDailyPlan(new Date());
  if (!plan) {
    plan = NutritionCalculator.buildDailyPlan({
      userProfile: profile,
      latestCheckIn,
      date: new Date(),
      baseCaloriesOverride: Storage.getCustomBaseCalories(),
    });
    Storage.saveDailyPlan(plan);
  }
  return plan;
}

function rebuildTodayPlanForTrainingToggle(isTrainingDay) {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();
  const current = Storage.getDailyPlan(new Date());
  if (!profile || !latestCheckIn) return;

  const updated = NutritionCalculator.buildDailyPlan({
    userProfile: profile,
    latestCheckIn,
    date: new Date(),
    isTrainingDay,
    baseCaloriesOverride: Storage.getCustomBaseCalories(),
  });

  if (current) {
    updated.workoutCompleted = current.workoutCompleted;
    updated.meals.forEach((meal) => {
      const prev = current.meals.find((m) => m.type === meal.type);
      if (prev) {
        meal.isCompleted = prev.isCompleted;
        meal.lastSuggestedRecipeJSON = prev.lastSuggestedRecipeJSON;
      }
    });
  }

  Storage.saveDailyPlan(updated);
}

function estimateConsumedCalories(plan) {
  const totalMacrosKcal =
    plan.targetProteinG * 4 + plan.targetCarbsG * 4 + plan.targetFatsG * 9;
  if (totalMacrosKcal <= 0) return 0;

  const completedKcal = plan.meals
    .filter((m) => m.isCompleted)
    .reduce(
      (sum, m) => sum + m.targetProteinG * 4 + m.targetCarbsG * 4 + m.targetFatsG * 9,
      0
    );

  return Math.round((completedKcal / totalMacrosKcal) * plan.targetCalories);
}

function openSheet(html) {
  sheetContentEl.innerHTML = html;
  sheetBackdropEl.classList.remove("hidden");
  sheetBackdropEl.setAttribute("aria-hidden", "false");
}

function closeSheet() {
  sheetBackdropEl.classList.add("hidden");
  sheetBackdropEl.setAttribute("aria-hidden", "true");
}

function renderRecipeHtml(meal, recipe) {
  const ingredients = (recipe.ingredients || [])
    .map(
      (ing) =>
        `<li><strong>${escapeHtml(ing.amount)}</strong> ${escapeHtml(ing.name)}</li>`
    )
    .join("");
  const steps = (recipe.steps || [])
    .map((step) => `<li>${escapeHtml(step)}</li>`)
    .join("");
  const macros = recipe.estimatedMacros || {};

  return `
    <div class="card-title-row">
      <h2 style="margin:0;">${escapeHtml(recipe.title || "Receta sugerida")}</h2>
      <span class="badge">${escapeHtml(recipe.prepTimeMinutes ?? 15)} min</span>
    </div>
    <p class="screen-subtitle" style="margin-bottom:10px;">
      ${MEAL_LABELS[meal.type]} · P: ${escapeHtml(macros.protein ?? "-")}g · C: ${escapeHtml(macros.carbs ?? "-")}g · G: ${escapeHtml(macros.fats ?? "-")}g
    </p>
    <h3 class="sheet-section-title">Ingredientes</h3>
    <ul class="exercise-list">${ingredients}</ul>
    <h3 class="sheet-section-title">Preparación</h3>
    <ol class="exercise-list">${steps}</ol>
    <button type="button" id="regenerate-recipe-btn" class="btn btn-primary full-width" style="margin-bottom:8px;">
      Generar otra idea
    </button>
  `;
}

function openMealSuggestionSheet(meal, profile, plan, forceRegenerate = false) {
  const settings = Storage.getSettings();
  const promptPreview = GeminiService.buildMealPrompt(meal, profile);

  // If cached recipe exists and user didn't request regenerate
  if (!forceRegenerate && meal.lastSuggestedRecipeJSON) {
    try {
      const cached = JSON.parse(meal.lastSuggestedRecipeJSON);
      openSheet(renderRecipeHtml(meal, cached));
      document
        .getElementById("regenerate-recipe-btn")
        ?.addEventListener("click", () =>
          openMealSuggestionSheet(meal, profile, plan, true)
        );
      return;
    } catch {
      // Fallback to regenerating or showing prompt
    }
  }

  if (!GeminiService.isConfigured(settings)) {
    openSheet(`
      <h2 style="margin: 0 0 6px;">Idea para ${MEAL_LABELS[meal.type]}</h2>
      <p class="screen-subtitle">Configura Gemini en Ajustes (⚙️) para generar recetas reales en JSON estructurado. Prompt preparado:</p>
      <div class="code-preview">${escapeHtml(promptPreview)}</div>
      <button type="button" id="open-settings-from-meal" class="btn btn-primary full-width" style="margin-bottom:8px;">
        Abrir Ajustes
      </button>
    `);
    document
      .getElementById("open-settings-from-meal")
      ?.addEventListener("click", openSettingsSheet);
    return;
  }

  openSheet(`
    <h2 style="margin: 0 0 6px;">Generando idea para ${MEAL_LABELS[meal.type]}…</h2>
    <p class="screen-subtitle">Consultando a Gemini con tus macros y alergias.</p>
  `);

  GeminiService.suggestMeal({ meal, profile, settings })
    .then((recipe) => {
      meal.lastSuggestedRecipeJSON = JSON.stringify(recipe);
      Storage.saveDailyPlan(plan);
      openSheet(renderRecipeHtml(meal, recipe));
      document
        .getElementById("regenerate-recipe-btn")
        ?.addEventListener("click", () =>
          openMealSuggestionSheet(meal, profile, plan, true)
        );
    })
    .catch((err) => {
      openSheet(`
        <h2 style="margin: 0 0 6px;">No se pudo generar la idea</h2>
        <p class="error-msg" style="margin-bottom:12px;">${escapeHtml(err.message)}</p>
        <button type="button" id="retry-recipe-btn" class="btn btn-primary full-width" style="margin-bottom:8px;">Reintentar</button>
      `);
      document
        .getElementById("retry-recipe-btn")
        ?.addEventListener("click", () =>
          openMealSuggestionSheet(meal, profile, plan, true)
        );
    });
}

function openSettingsSheet() {
  const settings = Storage.getSettings();
  const hasGemini = GeminiService.isConfigured(settings);
  const hasFirebase = FirebaseService.isConfigured(settings);

  openSheet(`
    <h2 style="margin: 0 0 6px;">Ajustes</h2>
    <p class="screen-subtitle" style="margin-bottom:12px;">
      Las claves se guardan solo en este dispositivo (<code>localStorage</code>).
    </p>
    <form id="settings-form">
      <h3 class="sheet-section-title">Gemini API ${hasGemini ? '<span class="badge">Activo</span>' : '<span class="badge badge-muted">Sin configurar</span>'}</h3>
      <div class="field">
        <label for="set-gemini-model">Modelo</label>
        <select id="set-gemini-model">
          <option value="gemini-3.5-flash-lite" ${settings.geminiModel === "gemini-3.5-flash-lite" ? "selected" : ""}>gemini-3.5-flash-lite (recomendado)</option>
          <option value="gemini-3.8-flash" ${settings.geminiModel === "gemini-3.8-flash" ? "selected" : ""}>gemini-3.8-flash</option>
        </select>
      </div>
      <div class="field">
        <label for="set-gemini-proxy">URL de Proxy (recomendado en producción)</label>
        <input id="set-gemini-proxy" type="url" value="${escapeHtml(settings.geminiProxyUrl)}" placeholder="https://tu-proxy.example/gemini">
      </div>
      <div class="field">
        <label for="set-gemini-key">O API Key directa (solo pruebas locales)</label>
        <input id="set-gemini-key" type="password" value="${escapeHtml(settings.geminiApiKey)}" placeholder="AIza...">
      </div>

      <h3 class="sheet-section-title" style="margin-top:14px;">Firebase (opcional) ${hasFirebase ? '<span class="badge">Configurado</span>' : '<span class="badge badge-muted">Local-only</span>'}</h3>
      <div class="field">
        <label for="set-firebase-json">Configuración Web JSON</label>
        <textarea id="set-firebase-json" rows="3" placeholder='{"apiKey":"...","authDomain":"...","projectId":"..."}'>${escapeHtml(settings.firebaseConfigJSON)}</textarea>
      </div>
      <div id="settings-feedback" class="screen-subtitle" style="margin-bottom:10px;"></div>
      <button type="submit" class="btn btn-primary full-width" style="margin-bottom:8px;">Guardar ajustes</button>
      ${hasFirebase ? `<button type="button" id="firebase-sync-btn" class="btn btn-secondary full-width" style="margin-bottom:8px;">Sincronizar ahora con Firestore</button>` : ""}
    </form>
  `);

  document.getElementById("settings-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const updated = {
      geminiModel: document.getElementById("set-gemini-model").value,
      geminiProxyUrl: document.getElementById("set-gemini-proxy").value.trim(),
      geminiApiKey: document.getElementById("set-gemini-key").value.trim(),
      firebaseConfigJSON: document.getElementById("set-firebase-json").value.trim(),
    };
    Storage.saveSettings(updated);
    document.getElementById("settings-feedback").textContent = "Ajustes guardados.";
    render();
  });

  document.getElementById("firebase-sync-btn")?.addEventListener("click", async () => {
    const feedback = document.getElementById("settings-feedback");
    feedback.textContent = "Sincronizando con Firestore…";
    try {
      const result = await FirebaseService.pushSnapshot({
        settings: Storage.getSettings(),
        profile: Storage.getProfile(),
        checkIns: Storage.getCheckIns(),
        latestPlan: Storage.getDailyPlan(new Date()),
        customBaseCalories: Storage.getCustomBaseCalories(),
      });
      feedback.textContent = `Sincronizado (UID: ${result.uid.slice(0, 8)}…).`;
    } catch (err) {
      feedback.textContent = `Error: ${err.message}`;
    }
  });
}

function renderOnboardingPreviewSummary() {
  const d = state.onboardingDraft;
  const tempProfile = new UserProfile({
    name: d.name || "Usuario",
    birthDate: d.birthDate,
    sex: d.sex,
    heightCm: Number(d.heightCm),
    goal: d.goal,
    activityLevel: d.activityLevel,
    trainingDaysPerWeek: d.trainingDaysList.length,
    trainingDaysList: d.trainingDaysList,
    allergiesAndRestrictions: parseAllergies(d.allergiesText),
  });
  const baseCalories = NutritionCalculator.calculateTargetCalories({
    weightKg: Number(d.weightKg),
    heightCm: tempProfile.heightCm,
    ageYears: tempProfile.getAge(),
    sex: tempProfile.sex,
    activityLevel: tempProfile.activityLevel,
    goal: tempProfile.goal,
    isTrainingDay: false,
  });
  const macros = NutritionCalculator.calculateMacros({
    targetCalories: baseCalories,
    weightKg: Number(d.weightKg),
  });
  const bodyFatPct = NutritionCalculator.calculateBodyFatUSNavy({
    sex: tempProfile.sex,
    heightCm: tempProfile.heightCm,
    waistCm: Number(d.waistCm),
    neckCm: parseOptionalNumber(d.neckCm),
    hipCm: parseOptionalNumber(d.hipCm),
  });
  return { tempProfile, baseCalories, macros, bodyFatPct };
}

function renderWelcomeView(profile, latestCheckIn) {
  tabBarEl.classList.add("hidden");
  const hasSavedPlan = Boolean(profile && latestCheckIn);
  const savedKcal = hasSavedPlan
    ? Storage.getCustomBaseCalories() ?? latestCheckIn.calculatedDailyCalories
    : null;

  if (hasSavedPlan) {
    const greetingName = profile.name ? `, ${escapeHtml(profile.name)}` : "";
    appEl.innerHTML = `
      <section class="welcome-screen">
        <div class="welcome-logo" aria-hidden="true">🥗</div>
        <h1>¡Hola${greetingName}!</h1>
        <p class="welcome-tagline">Tu plan de <strong>${savedKcal} kcal/día</strong> está listo para hoy.</p>
        <button type="button" id="welcome-continue-btn" class="btn btn-primary full-width">
          Continuar
        </button>
        <p class="welcome-note">¿Quieres empezar de cero? Puedes reiniciar tus datos en Evolución.</p>
      </section>
    `;

    document.getElementById("welcome-continue-btn").addEventListener("click", () => {
      state.view = "main";
      state.tab = "today";
      render();
    });
    return;
  }

  appEl.innerHTML = `
    <section class="welcome-screen">
      <div class="welcome-logo" aria-hidden="true">🥗</div>
      <h1>MiDietista</h1>
      <p class="welcome-tagline">Controla tu alimentación por bloques, sin pesar cada ingrediente ni complicarte.</p>

      <div class="card welcome-features">
        <div class="welcome-feature">
          <div class="welcome-feature-icon" aria-hidden="true">🎯</div>
          <div>
            <strong>Plan a tu medida</strong>
            <span>Calculamos tus calorías, proteínas, carbos y grasas según tu objetivo.</span>
          </div>
        </div>
        <div class="welcome-feature">
          <div class="welcome-feature-icon" aria-hidden="true">🍗</div>
          <div>
            <strong>Equivalencias reales</strong>
            <span>Ejemplos claros de alimentos en cada una de tus 5 comidas.</span>
          </div>
        </div>
        <div class="welcome-feature">
          <div class="welcome-feature-icon" aria-hidden="true">📈</div>
          <div>
            <strong>Evolución cada 14 días</strong>
            <span>Sigue tu peso y medidas para ajustar tu plan automáticamente.</span>
          </div>
        </div>
      </div>

      <button type="button" id="welcome-start-btn" class="btn btn-primary full-width">
        Nuevo estudio de dieta
      </button>
      <p class="welcome-note">Tus datos se guardan solo en tu dispositivo · Menos de 1 minuto</p>
    </section>
  `;

  document.getElementById("welcome-start-btn").addEventListener("click", () => {
    state.onboardingError = "";
    state.onboardingStep = 1;
    state.view = "onboarding";
    render();
  });
}

function renderOnboarding() {
  tabBarEl.classList.add("hidden");
  const step = state.onboardingStep;
  const d = state.onboardingDraft;

  const dots = [1, 2, 3, 4]
    .map((n) => `<div class="step-dot ${n <= step ? "active" : ""}"></div>`)
    .join("");

  let bodyHtml = "";

  if (step === 1) {
    bodyHtml = `
      <h2>Paso 1: Datos básicos</h2>
      <div class="field">
        <label for="ob-name">Nombre</label>
        <input id="ob-name" type="text" value="${escapeHtml(d.name)}" placeholder="Tu nombre">
      </div>
      <div class="field">
        <label for="ob-birth">Fecha de nacimiento</label>
        <input id="ob-birth" type="date" value="${escapeHtml(d.birthDate)}" required>
      </div>
      <div class="field">
        <label for="ob-sex">Sexo</label>
        <select id="ob-sex">
          <option value="${Sex.MALE}" ${d.sex === Sex.MALE ? "selected" : ""}>Hombre</option>
          <option value="${Sex.FEMALE}" ${d.sex === Sex.FEMALE ? "selected" : ""}>Mujer</option>
        </select>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="ob-height">Altura (cm)</label>
          <input id="ob-height" type="number" step="0.5" min="100" max="240" value="${escapeHtml(d.heightCm)}" required>
        </div>
        <div class="field">
          <label for="ob-weight">Peso (kg)</label>
          <input id="ob-weight" type="number" step="0.1" min="30" max="300" value="${escapeHtml(d.weightKg)}" required>
        </div>
      </div>
    `;
  } else if (step === 2) {
    bodyHtml = `
      <h2>Paso 2: Medidas iniciales</h2>
      <p class="screen-subtitle">Cintura obligatoria. Con cuello (y cadera en mujeres) se estima tu % de grasa.</p>
      <div class="field" style="margin-top: 12px;">
        <label for="ob-waist">Cintura (cm) *</label>
        <input id="ob-waist" type="number" step="0.1" min="40" max="200" value="${escapeHtml(d.waistCm)}" required>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="ob-chest">Pecho (cm)</label>
          <input id="ob-chest" type="number" step="0.1" value="${escapeHtml(d.chestCm)}" placeholder="Opcional">
        </div>
        <div class="field">
          <label for="ob-neck">Cuello (cm)</label>
          <input id="ob-neck" type="number" step="0.1" value="${escapeHtml(d.neckCm)}" placeholder="Para % grasa">
        </div>
        <div class="field">
          <label for="ob-hip">Cadera (cm)</label>
          <input id="ob-hip" type="number" step="0.1" value="${escapeHtml(d.hipCm)}" placeholder="Opcional">
        </div>
        <div class="field">
          <label for="ob-quads">Muslos (cm)</label>
          <input id="ob-quads" type="number" step="0.1" value="${escapeHtml(d.quadsCm)}" placeholder="Opcional">
        </div>
      </div>
      <div class="field">
        <label for="ob-biceps">Bíceps (cm)</label>
        <input id="ob-biceps" type="number" step="0.1" value="${escapeHtml(d.bicepsCm)}" placeholder="Opcional">
      </div>
    `;
  } else if (step === 3) {
    const chips = WEEK_DAYS.map((day) => {
      const selected = d.trainingDaysList.includes(day.id);
      return `<button type="button" class="day-chip ${selected ? "selected" : ""}" data-day="${day.id}">${day.label}</button>`;
    }).join("");

    bodyHtml = `
      <h2>Paso 3: Objetivo y rutina</h2>
      <div class="field">
        <label for="ob-goal">Objetivo principal</label>
        <select id="ob-goal">
          <option value="${Goal.LOSE_WEIGHT}" ${d.goal === Goal.LOSE_WEIGHT ? "selected" : ""}>Perder peso</option>
          <option value="${Goal.MAINTAIN}" ${d.goal === Goal.MAINTAIN ? "selected" : ""}>Mantener</option>
          <option value="${Goal.GAIN_MUSCLE}" ${d.goal === Goal.GAIN_MUSCLE ? "selected" : ""}>Ganar músculo</option>
        </select>
      </div>
      <div class="field">
        <label for="ob-activity">Nivel de actividad</label>
        <select id="ob-activity">
          ${Object.entries(ACTIVITY_LABELS)
            .map(
              ([val, label]) =>
                `<option value="${val}" ${d.activityLevel === val ? "selected" : ""}>${label}</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="field">
        <label>Días de entrenamiento</label>
        <div class="day-chips">${chips}</div>
      </div>
      <div class="field">
        <label for="ob-allergies">Alergias o restricciones (separadas por coma)</label>
        <input id="ob-allergies" type="text" value="${escapeHtml(d.allergiesText)}" placeholder="Ej: lactosa, frutos secos">
      </div>
    `;
  } else {
    const { baseCalories, macros, bodyFatPct } = renderOnboardingPreviewSummary();
    bodyHtml = `
      <h2>Paso 4: Tu plan base</h2>
      <p class="screen-subtitle">Calculado con Mifflin-St Jeor (día de descanso).</p>
      <div class="kcal-hero" style="margin-top: 12px;">
        <span class="value">${baseCalories} kcal</span>
        <span class="goal">+250 kcal en días de entreno</span>
      </div>
      <div class="macro-pills">
        <div class="macro-pill"><strong>${macros.proteinG}g</strong><span>Proteína</span></div>
        <div class="macro-pill"><strong>${macros.carbsG}g</strong><span>Hidratos</span></div>
        <div class="macro-pill"><strong>${macros.fatsG}g</strong><span>Grasas</span></div>
      </div>
      ${bodyFatPct !== null ? `<p class="screen-subtitle">Grasa corporal estimada (US Navy): <strong>${bodyFatPct}%</strong></p>` : ""}
      <p class="disclaimer">
        <strong>Aviso:</strong> MiDietista es una aplicación orientativa de apoyo nutricional y no sustituye el diagnóstico ni el seguimiento de un profesional sanitario o dietista-nutricionista.
      </p>
    `;
  }

  appEl.innerHTML = `
    <div class="screen-header">
      <div>
        <h1>MiDietista</h1>
        <p class="screen-subtitle">Nuevo estudio de dieta</p>
      </div>
      <button type="button" id="ob-home-btn" class="btn btn-ghost">← Inicio</button>
    </div>
    <div class="steps-indicator">${dots}</div>
    <form id="onboarding-form" class="card">
      ${bodyHtml}
      ${state.onboardingError ? `<p class="error-msg">${escapeHtml(state.onboardingError)}</p>` : ""}
      <div class="form-actions">
        ${step > 1 ? `<button type="button" id="ob-prev" class="btn btn-secondary">Atrás</button>` : ""}
        <button type="submit" class="btn btn-primary">${step < 4 ? "Siguiente" : "Empezar"}</button>
      </div>
    </form>
  `;

  attachOnboardingListeners();
}

function saveOnboardingStepInputs() {
  const step = state.onboardingStep;
  const d = state.onboardingDraft;

  if (step === 1) {
    d.name = document.getElementById("ob-name").value.trim();
    d.birthDate = document.getElementById("ob-birth").value;
    d.sex = document.getElementById("ob-sex").value;
    d.heightCm = document.getElementById("ob-height").value;
    d.weightKg = document.getElementById("ob-weight").value;
  } else if (step === 2) {
    d.waistCm = document.getElementById("ob-waist").value;
    d.chestCm = document.getElementById("ob-chest").value;
    d.neckCm = document.getElementById("ob-neck").value;
    d.hipCm = document.getElementById("ob-hip").value;
    d.quadsCm = document.getElementById("ob-quads").value;
    d.bicepsCm = document.getElementById("ob-biceps").value;
  } else if (step === 3) {
    d.goal = document.getElementById("ob-goal").value;
    d.activityLevel = document.getElementById("ob-activity").value;
    d.allergiesText = document.getElementById("ob-allergies").value;
  }
}

function attachOnboardingListeners() {
  const form = document.getElementById("onboarding-form");
  const prevBtn = document.getElementById("ob-prev");

  document.getElementById("ob-home-btn")?.addEventListener("click", () => {
    saveOnboardingStepInputs();
    state.onboardingError = "";
    state.view = "welcome";
    render();
  });

  document.querySelectorAll(".day-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const dayId = Number(chip.dataset.day);
      const list = state.onboardingDraft.trainingDaysList;
      if (list.includes(dayId)) {
        state.onboardingDraft.trainingDaysList = list.filter((x) => x !== dayId);
      } else {
        state.onboardingDraft.trainingDaysList = [...list, dayId].sort((a, b) => a - b);
      }
      chip.classList.toggle("selected");
    });
  });

  if (prevBtn) {
    prevBtn.addEventListener("click", () => {
      saveOnboardingStepInputs();
      state.onboardingError = "";
      state.onboardingStep -= 1;
      render();
    });
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    saveOnboardingStepInputs();
    state.onboardingError = "";
    const d = state.onboardingDraft;

    if (state.onboardingStep === 1) {
      if (!d.birthDate || Number(d.heightCm) <= 0 || Number(d.weightKg) <= 0) {
        state.onboardingError = "Completa fecha de nacimiento, altura y peso válidos.";
        render();
        return;
      }
      state.onboardingStep = 2;
      render();
      return;
    }

    if (state.onboardingStep === 2) {
      if (Number(d.waistCm) <= 0) {
        state.onboardingError = "La medida de cintura es obligatoria.";
        render();
        return;
      }
      state.onboardingStep = 3;
      render();
      return;
    }

    if (state.onboardingStep === 3) {
      state.onboardingStep = 4;
      render();
      return;
    }

    const { tempProfile, baseCalories, bodyFatPct } = renderOnboardingPreviewSummary();
    const initialCheckIn = new BodyCheckIn({
      date: new Date(),
      weightKg: Number(d.weightKg),
      waistCm: Number(d.waistCm),
      chestCm: parseOptionalNumber(d.chestCm),
      neckCm: parseOptionalNumber(d.neckCm),
      hipCm: parseOptionalNumber(d.hipCm),
      quadsCm: parseOptionalNumber(d.quadsCm),
      bicepsCm: parseOptionalNumber(d.bicepsCm),
      calculatedBodyFatPct: bodyFatPct,
      calculatedDailyCalories: baseCalories,
    });

    Storage.saveProfile(tempProfile);
    Storage.addCheckIn(initialCheckIn);
    Storage.saveCustomBaseCalories(baseCalories);
    const plan = NutritionCalculator.buildDailyPlan({
      userProfile: tempProfile,
      latestCheckIn: initialCheckIn,
      date: new Date(),
      baseCaloriesOverride: baseCalories,
    });
    Storage.saveDailyPlan(plan);
    state.view = "main";
    state.tab = "today";
    render();
  });
}

function renderTodayTab(profile, plan) {
  const consumed = estimateConsumedCalories(plan);
  const progressPct = Math.min(100, Math.round((consumed / plan.targetCalories) * 100));
  const completedCount = plan.meals.filter((m) => m.isCompleted).length;
  const workout = getWorkoutForDate(plan.date);

  const mealCards = plan.meals
    .map((meal) => {
      const eq = getMealMacroEquivalents(meal, profile.allergiesAndRestrictions);
      return `
      <article class="card meal-card ${meal.isCompleted ? "completed" : ""}">
        <div class="card-title-row">
          <h3>${MEAL_LABELS[meal.type]}</h3>
          ${meal.targetVeggiesG > 0 ? `<span class="badge">~${meal.targetVeggiesG}g verdura</span>` : ""}
        </div>
        <div class="meal-macro-list">
          <div class="meal-macro-row">
            <div class="meal-macro-head">
              <span>Proteínas</span>
              <strong>${meal.targetProteinG} g</strong>
            </div>
            ${eq.protein ? `<div class="meal-macro-hint">${escapeHtml(eq.protein)}</div>` : ""}
          </div>
          <div class="meal-macro-row">
            <div class="meal-macro-head">
              <span>Carbos</span>
              <strong>${meal.targetCarbsG} g</strong>
            </div>
            ${eq.carbs ? `<div class="meal-macro-hint">${escapeHtml(eq.carbs)}</div>` : ""}
          </div>
          <div class="meal-macro-row">
            <div class="meal-macro-head">
              <span>Grasas</span>
              <strong>${meal.targetFatsG} g</strong>
            </div>
            ${eq.fats ? `<div class="meal-macro-hint">${escapeHtml(eq.fats)}</div>` : ""}
          </div>
        </div>
        <div class="meal-actions">
          <label class="check-label">
            <input type="checkbox" data-meal-id="${escapeHtml(meal.id)}" ${meal.isCompleted ? "checked" : ""}>
            Comida realizada
          </label>
          <button type="button" class="btn btn-ghost" data-suggest-meal-id="${escapeHtml(meal.id)}">
            ${meal.lastSuggestedRecipeJSON ? "Ver idea" : "Sugerir idea"}
          </button>
        </div>
      </article>
    `;
    })
    .join("");

  return `
    <div class="screen-header">
      <div>
        <h1>Hola${profile.name ? `, ${escapeHtml(profile.name)}` : ""}</h1>
        <p class="screen-subtitle">${formatDateShort(plan.date)} · ${completedCount}/5 comidas</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <span class="badge">${GOAL_LABELS[profile.goal]}</span>
        <button type="button" id="open-settings-btn" class="icon-btn" aria-label="Ajustes">⚙️</button>
      </div>
    </div>

    <section class="card">
      <div class="kcal-hero">
        <span class="value">${consumed} kcal</span>
        <span class="goal">de ${plan.targetCalories} kcal</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width: ${progressPct}%"></div>
      </div>
      <div class="macro-pills">
        <div class="macro-pill"><strong>${plan.targetProteinG} g</strong><span>Proteínas</span></div>
        <div class="macro-pill"><strong>${plan.targetCarbsG} g</strong><span>Carbos</span></div>
        <div class="macro-pill"><strong>${plan.targetFatsG} g</strong><span>Grasas</span></div>
      </div>
      <div class="toggle-row">
        <div>
          <span class="toggle-label">¿Hoy entrenas?</span>
          <span class="toggle-hint">${plan.isTrainingDay ? "Día activo (+250 kcal en carbos)" : "Día de descanso (kcal base)"}</span>
        </div>
        <label class="switch" aria-label="¿Hoy entrenas?">
          <input id="training-toggle" type="checkbox" ${plan.isTrainingDay ? "checked" : ""}>
          <span class="slider"></span>
        </label>
      </div>
    </section>

    ${mealCards}

    <section class="card">
      <div class="card-title-row">
        <h3>Tu movimiento de hoy (${workout.durationMinutes} min)</h3>
        <span class="badge ${plan.workoutCompleted ? "" : "badge-muted"}">${plan.workoutCompleted ? "Completado" : workout.focus}</span>
      </div>
      <p style="margin: 4px 0 6px; font-weight: 600;">${escapeHtml(workout.title)}</p>
      <ul class="exercise-list">
        ${workout.exercises.map((ex) => `<li>${escapeHtml(ex)}</li>`).join("")}
      </ul>
      <button type="button" id="workout-toggle-btn" class="btn ${plan.workoutCompleted ? "btn-secondary" : "btn-primary"} full-width">
        ${plan.workoutCompleted ? "Desmarcar rutina" : "Marcar rutina completada"}
      </button>
    </section>
  `;
}

function buildEvolutionChartSvg(checkIns) {
  if (!checkIns.length) return "";
  const width = 320;
  const height = 160;
  const padX = 28;
  const padY = 18;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const mapSeries = (values) => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    return values.map((v, i) => {
      const x =
        values.length === 1
          ? padX + innerW / 2
          : padX + (i / (values.length - 1)) * innerW;
      const y = padY + innerH - ((v - min) / range) * innerH;
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, v };
    });
  };

  const weightPts = mapSeries(checkIns.map((c) => c.weightKg));
  const waistPts = mapSeries(checkIns.map((c) => c.waistCm));
  const toPolyline = (pts) => pts.map((p) => `${p.x},${p.y}`).join(" ");
  const toDots = (pts, color) =>
    pts
      .map(
        (p) =>
          `<circle cx="${p.x}" cy="${p.y}" r="4" fill="${color}" stroke="#fff" stroke-width="1.5" />`
      )
      .join("");

  return `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolución de peso y cintura">
      <line x1="${padX}" y1="${padY}" x2="${width - padX}" y2="${padY}" stroke="#e5e9ee" stroke-dasharray="3 3" />
      <line x1="${padX}" y1="${height / 2}" x2="${width - padX}" y2="${height / 2}" stroke="#e5e9ee" stroke-dasharray="3 3" />
      <line x1="${padX}" y1="${height - padY}" x2="${width - padX}" y2="${height - padY}" stroke="#dfe5ea" />
      ${weightPts.length > 1 ? `<polyline fill="none" stroke="#1f7a5c" stroke-width="2.5" points="${toPolyline(weightPts)}" />` : ""}
      ${waistPts.length > 1 ? `<polyline fill="none" stroke="#2f6fde" stroke-width="2.5" points="${toPolyline(waistPts)}" />` : ""}
      ${toDots(weightPts, "#1f7a5c")}
      ${toDots(waistPts, "#2f6fde")}
    </svg>
    <div class="chart-legend">
      <span><span class="legend-dot" style="background:#1f7a5c"></span>Peso (${checkIns[checkIns.length - 1].weightKg} kg)</span>
      <span><span class="legend-dot" style="background:#2f6fde"></span>Cintura (${checkIns[checkIns.length - 1].waistCm} cm)</span>
    </div>
  `;
}

function renderEvolutionTab() {
  const checkIns = Storage.getCheckIns();
  const latest = checkIns[checkIns.length - 1];
  const msPerDay = 1000 * 60 * 60 * 24;
  const daysElapsed = Math.floor((Date.now() - latest.date.getTime()) / msPerDay);
  const daysRemaining = Math.max(0, 14 - daysElapsed);

  const historyRows = [...checkIns]
    .reverse()
    .map(
      (c) => `
      <div style="display:flex;justify-content:space-between;padding:8px 0;border-top:1px solid var(--border);font-size:0.86rem;">
        <span>${formatDateShort(c.date)}</span>
        <span>
          <strong>${c.weightKg} kg</strong> · ${c.waistCm} cm${c.calculatedBodyFatPct !== null ? ` · ${c.calculatedBodyFatPct}%` : ""} · ${c.calculatedDailyCalories} kcal
        </span>
      </div>`
    )
    .join("");

  return `
    <div class="screen-header">
      <div>
        <h1>Evolución</h1>
        <p class="screen-subtitle">Check-in bisemanal de peso y medidas</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" id="open-settings-btn" class="icon-btn" aria-label="Ajustes">⚙️</button>
      </div>
    </div>

    <section class="card">
      <div class="card-title-row">
        <h2>Próximo check-in</h2>
        <span class="badge">${daysRemaining === 0 ? "¡Toca hoy!" : `Faltan ${daysRemaining} días`}</span>
      </div>
      <p class="screen-subtitle" style="margin-bottom: 12px;">
        Objetivo base: <strong>${Storage.getCustomBaseCalories() ?? latest.calculatedDailyCalories} kcal</strong>
        ${latest.calculatedBodyFatPct !== null ? ` · Grasa est.: <strong>${latest.calculatedBodyFatPct}%</strong>` : ""}
      </p>
      <button type="button" id="toggle-checkin-form" class="btn ${state.showCheckInForm ? "btn-secondary" : "btn-primary"} full-width">
        ${state.showCheckInForm ? "Cancelar" : "Registrar nuevo check-in"}
      </button>
    </section>

    ${
      state.showCheckInForm
        ? `
      <form id="checkin-form" class="card">
        <h3 style="margin-bottom: 10px;">Nuevo registro</h3>
        <div class="field-grid">
          <div class="field">
            <label for="ci-weight">Peso (kg) *</label>
            <input id="ci-weight" type="number" step="0.1" value="${escapeHtml(latest.weightKg)}" required>
          </div>
          <div class="field">
            <label for="ci-waist">Cintura (cm) *</label>
            <input id="ci-waist" type="number" step="0.1" value="${escapeHtml(latest.waistCm)}" required>
          </div>
          <div class="field">
            <label for="ci-neck">Cuello (cm)</label>
            <input id="ci-neck" type="number" step="0.1" value="${escapeHtml(latest.neckCm ?? "")}" placeholder="Para % grasa">
          </div>
          <div class="field">
            <label for="ci-hip">Cadera (cm)</label>
            <input id="ci-hip" type="number" step="0.1" value="${escapeHtml(latest.hipCm ?? "")}" placeholder="Opcional">
          </div>
        </div>
        ${state.checkInError ? `<p class="error-msg">${escapeHtml(state.checkInError)}</p>` : ""}
        <button type="submit" class="btn btn-primary full-width">Guardar y recalibrar</button>
      </form>
    `
        : ""
    }

    <section class="card">
      <h3 style="margin-bottom: 8px;">Gráfica de progreso</h3>
      ${buildEvolutionChartSvg(checkIns)}
    </section>

    <section class="card">
      <div class="card-title-row">
        <h3>Historial (${checkIns.length})</h3>
        ${
          state.confirmingReset
            ? `<div style="display:flex;gap:6px;">
                <button type="button" id="cancel-reset-btn" class="btn btn-secondary" style="padding:4px 8px;font-size:0.78rem;">Cancelar</button>
                <button type="button" id="confirm-reset-btn" class="btn" style="background:var(--danger);color:#fff;padding:4px 8px;font-size:0.78rem;">Confirmar</button>
              </div>`
            : `<button type="button" id="reset-app-btn" class="btn-danger-ghost">Reiniciar datos</button>`
        }
      </div>
      ${historyRows}
    </section>
  `;
}

function renderAssistantTab(profile, latestCheckIn, plan) {
  const configured = GeminiService.isConfigured(Storage.getSettings());
  const bubbles = state.chatMessages
    .map(
      (msg) =>
        `<div class="chat-bubble ${msg.role}">${escapeHtml(msg.text)}</div>`
    )
    .join("");

  return `
    <div class="screen-header">
      <div>
        <h1>Asistente</h1>
        <p class="screen-subtitle">${configured ? "Gemini conectado" : "Configura Gemini en Ajustes"}</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" id="clear-chat-btn" class="btn-danger-ghost">Limpiar</button>
        <button type="button" id="open-settings-btn" class="icon-btn" aria-label="Ajustes">⚙️</button>
      </div>
    </div>

    <section class="card">
      <details style="margin-bottom:10px;">
        <summary style="cursor:pointer;font-size:0.85rem;font-weight:600;color:var(--muted);">Ver contexto inyectado</summary>
        <div class="code-preview">${escapeHtml(GeminiService.buildChatSystemInstruction({ profile, latestCheckIn, plan }))}</div>
      </details>
      <div id="chat-messages" class="chat-messages">${bubbles}</div>
      ${state.chatError ? `<p class="error-msg" style="margin-bottom:8px;">${escapeHtml(state.chatError)}</p>` : ""}
      <form id="chat-form" class="chat-form">
        <input id="chat-input" type="text" placeholder="Escribe una duda nutricional..." autocomplete="off" ${state.chatSending ? "disabled" : ""} required>
        <button type="submit" class="btn btn-primary" ${state.chatSending ? "disabled" : ""}>${state.chatSending ? "…" : "Enviar"}</button>
      </form>
    </section>
  `;
}

function attachMainListeners(profile, latestCheckIn, plan) {
  document.getElementById("open-settings-btn")?.addEventListener("click", openSettingsSheet);

  if (state.tab === "today") {
    const toggle = document.getElementById("training-toggle");
    toggle.addEventListener("change", () => {
      rebuildTodayPlanForTrainingToggle(toggle.checked);
      render();
    });

    document.querySelectorAll("input[data-meal-id]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const meal = plan.meals.find((m) => m.id === cb.dataset.mealId);
        if (meal) {
          meal.isCompleted = cb.checked;
          Storage.saveDailyPlan(plan);
          render();
        }
      });
    });

    document.querySelectorAll("button[data-suggest-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const meal = plan.meals.find((m) => m.id === btn.dataset.suggestMealId);
        if (meal) openMealSuggestionSheet(meal, profile, plan, false);
      });
    });

    document.getElementById("workout-toggle-btn").addEventListener("click", () => {
      plan.workoutCompleted = !plan.workoutCompleted;
      Storage.saveDailyPlan(plan);
      render();
    });
  } else if (state.tab === "evolution") {
    document.getElementById("toggle-checkin-form").addEventListener("click", () => {
      state.showCheckInForm = !state.showCheckInForm;
      state.checkInError = "";
      render();
    });

    document.getElementById("reset-app-btn")?.addEventListener("click", () => {
      state.confirmingReset = true;
      render();
    });

    document.getElementById("cancel-reset-btn")?.addEventListener("click", () => {
      state.confirmingReset = false;
      render();
    });

    document.getElementById("confirm-reset-btn")?.addEventListener("click", () => {
      Storage.clearAll();
      state.confirmingReset = false;
      state.view = "welcome";
      state.onboardingStep = 1;
      state.showCheckInForm = false;
      state.chatMessages = [DEFAULT_WELCOME_MESSAGE];
      render();
    });

    const form = document.getElementById("checkin-form");
    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const weightKg = Number(document.getElementById("ci-weight").value);
        const waistCm = Number(document.getElementById("ci-waist").value);
        if (weightKg <= 0 || waistCm <= 0) {
          state.checkInError = "Peso y cintura deben ser mayores que 0.";
          render();
          return;
        }

        const neckCm = parseOptionalNumber(document.getElementById("ci-neck").value);
        const hipCm = parseOptionalNumber(document.getElementById("ci-hip").value);
        const bodyFatPct = NutritionCalculator.calculateBodyFatUSNavy({
          sex: profile.sex,
          heightCm: profile.heightCm,
          waistCm,
          neckCm,
          hipCm,
        });

        const draftCheckIn = new BodyCheckIn({
          date: new Date(),
          weightKg,
          waistCm,
          neckCm,
          hipCm,
          calculatedBodyFatPct: bodyFatPct,
        });

        const newBaseCalories = NutritionCalculator.recalibrateBiweekly({
          previousCheckIn: latestCheckIn,
          currentCheckIn: draftCheckIn,
          goal: profile.goal,
          sex: profile.sex,
        });

        draftCheckIn.calculatedDailyCalories = newBaseCalories;
        Storage.addCheckIn(draftCheckIn);
        Storage.saveCustomBaseCalories(newBaseCalories);

        const updatedPlan = NutritionCalculator.buildDailyPlan({
          userProfile: profile,
          latestCheckIn: draftCheckIn,
          date: new Date(),
          isTrainingDay: plan.isTrainingDay,
          baseCaloriesOverride: newBaseCalories,
        });
        Storage.saveDailyPlan(updatedPlan);

        state.showCheckInForm = false;
        state.checkInError = "";
        render();
      });
    }
  } else if (state.tab === "assistant") {
    const chatForm = document.getElementById("chat-form");
    const chatInput = document.getElementById("chat-input");
    const messagesEl = document.getElementById("chat-messages");
    messagesEl.scrollTop = messagesEl.scrollHeight;

    document.getElementById("clear-chat-btn")?.addEventListener("click", () => {
      state.chatMessages = [DEFAULT_WELCOME_MESSAGE];
      state.chatError = "";
      Storage.saveChatHistory([]);
      render();
    });

    chatForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = chatInput.value.trim();
      if (!text || state.chatSending) return;

      state.chatError = "";
      state.chatMessages.push({ role: "user", text });
      Storage.saveChatHistory(state.chatMessages);

      const settings = Storage.getSettings();
      if (!GeminiService.isConfigured(settings)) {
        state.chatMessages.push({
          role: "assistant",
          text: "Para responder en vivo necesito tu API key o URL de proxy de Gemini. Pulsa ⚙️ arriba para configurarlo.",
        });
        Storage.saveChatHistory(state.chatMessages);
        render();
        return;
      }

      state.chatSending = true;
      render();

      try {
        const reply = await GeminiService.sendChatMessage({
          history: state.chatMessages,
          profile,
          latestCheckIn,
          plan,
          settings,
        });
        state.chatMessages.push({ role: "assistant", text: reply });
        Storage.saveChatHistory(state.chatMessages);
      } catch (err) {
        state.chatError = err.message;
      } finally {
        state.chatSending = false;
        render();
      }
    });
  }
}

function render() {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();

  if (state.view === "welcome") {
    renderWelcomeView(profile, latestCheckIn);
    return;
  }

  if (state.view === "onboarding") {
    renderOnboarding();
    return;
  }

  if (!profile || !latestCheckIn) {
    state.view = "welcome";
    renderWelcomeView(null, null);
    return;
  }

  const plan = getOrCreateTodayPlan();
  tabBarEl.classList.remove("hidden");
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.tab);
  });

  if (state.tab === "today") {
    appEl.innerHTML = renderTodayTab(profile, plan);
  } else if (state.tab === "evolution") {
    appEl.innerHTML = renderEvolutionTab();
  } else {
    appEl.innerHTML = renderAssistantTab(profile, latestCheckIn, plan);
  }

  attachMainListeners(profile, latestCheckIn, plan);
}

// Register Service Worker for offline PWA support
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tab = btn.dataset.tab;
    render();
  });
});

sheetCloseEl.addEventListener("click", closeSheet);
sheetBackdropEl.addEventListener("click", (e) => {
  if (e.target === sheetBackdropEl) closeSheet();
});

render();
