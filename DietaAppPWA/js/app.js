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
import { Storage, getDateKey, parseDateKey } from "./storage.js";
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

const DEFAULT_CHAT_SUGGESTIONS = [
  "¿Qué te parece lo que he comido hoy?",
  "Créame una cena con mis alimentos guardados",
  "¿Cómo voy de evolución y qué ajustarías?",
  "Dame una idea para lo que me queda hoy",
];

const appHeaderEl = document.getElementById("app-header");
const headerSettingsBtnEl = document.getElementById("header-settings-btn");
const appEl = document.getElementById("app");
const tabBarEl = document.getElementById("tab-bar");
const sheetBackdropEl = document.getElementById("sheet-backdrop");
const sheetContentEl = document.getElementById("sheet-content");
const sheetCloseEl = document.getElementById("sheet-close");

const state = {
  view: "welcome", // "welcome" | "onboarding" | "main"
  tab: "today",
  selectedDateKey: getDateKey(new Date()),
  foodSearchQuery: "",
  foodsLibraryExpanded: false,
  mealsLibraryExpanded: false,
  sportsLibraryExpanded: false,
  expandedMeals: {},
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
    return saved.filter(
      (m) =>
        !(
          m.role === "assistant" &&
          typeof m.text === "string" &&
          (m.text.includes("API key") || m.text.includes("proxy de Gemini"))
        )
    );
  })(),
  cloudUser: null,
  cloudSyncStatus: "local", // "local" | "syncing" | "synced" | "error"
};

let cloudSyncTimer = null;

function scheduleCloudSync() {
  if (!state.cloudUser) return;
  clearTimeout(cloudSyncTimer);
  state.cloudSyncStatus = "syncing";
  cloudSyncTimer = setTimeout(async () => {
    try {
      await FirebaseService.saveState(
        Storage.getSettings(),
        state.cloudUser.uid,
        Storage.exportSnapshot()
      );
      state.cloudSyncStatus = "synced";
    } catch (err) {
      console.warn("Cloud sync error:", err);
      state.cloudSyncStatus = "error";
    }
  }, 600);
}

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

function shiftDateKey(dateKey, deltaDays) {
  const d = parseDateKey(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return getDateKey(d);
}

function formatDateNavLabel(dateKey) {
  const todayKey = getDateKey(new Date());
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const date = parseDateKey(dateKey);
  const short = formatDateShort(date);
  if (dateKey === todayKey) return `Hoy · ${short}`;
  if (dateKey === yesterdayKey) return `Ayer · ${short}`;
  const weekday = new Intl.DateTimeFormat("es-ES", { weekday: "short" }).format(date);
  const cap = weekday.charAt(0).toUpperCase() + weekday.slice(1).replace(".", "");
  return `${cap} · ${short}`;
}

function createPlanForDateKey(dateKey) {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();
  if (!profile || !latestCheckIn) return null;

  const plan = NutritionCalculator.buildDailyPlan({
    userProfile: profile,
    latestCheckIn,
    date: parseDateKey(dateKey),
    baseCaloriesOverride: Storage.getCustomBaseCalories(),
  });
  Storage.saveDailyPlan(plan);
  return plan;
}

function getPlanForDateKey(dateKey) {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();
  if (!profile || !latestCheckIn) return null;

  const existing = Storage.getDailyPlanByKey(dateKey);
  if (existing) return existing;

  // Auto-create only for today; past days show empty state until user chooses to log them
  if (dateKey === getDateKey(new Date())) {
    return createPlanForDateKey(dateKey);
  }
  return null;
}

function rebuildPlanForTrainingToggle(dateKey, isTrainingDay, nextLoggedWorkouts = undefined) {
  const profile = Storage.getProfile();
  const latestCheckIn = Storage.getLatestCheckIn();
  const current = Storage.getDailyPlanByKey(dateKey);
  if (!profile || !latestCheckIn) return;

  const workouts =
    nextLoggedWorkouts !== undefined
      ? nextLoggedWorkouts
      : isTrainingDay && current
        ? current.loggedWorkouts
        : [];

  const totalBurned = workouts.reduce((sum, w) => sum + (Number(w.caloriesBurned) || 0), 0);

  const updated = NutritionCalculator.buildDailyPlan({
    userProfile: profile,
    latestCheckIn,
    date: parseDateKey(dateKey),
    isTrainingDay,
    trainingExtraCalories: isTrainingDay && totalBurned > 0 ? totalBurned : null,
    baseCaloriesOverride: Storage.getCustomBaseCalories(),
  });

  updated.loggedWorkouts = isTrainingDay ? workouts : [];

  if (current) {
    updated.workoutCompleted = current.workoutCompleted;
    updated.waterGlasses = current.waterGlasses || 0;
    updated.meals.forEach((meal) => {
      const prev = current.meals.find((m) => m.type === meal.type);
      if (prev) {
        meal.isCompleted = prev.isCompleted;
        meal.lastSuggestedRecipeJSON = prev.lastSuggestedRecipeJSON;
        meal.loggedFoods = prev.loggedFoods;
      }
    });
  }

  Storage.saveDailyPlan(updated);
}

function calculateConsumedTotals(plan) {
  const totalMacrosKcal =
    plan.targetProteinG * 4 + plan.targetCarbsG * 4 + plan.targetFatsG * 9;

  return plan.meals.reduce(
    (acc, meal) => {
      if (meal.loggedFoods.length > 0) {
        const logged = meal.getLoggedTotals();
        return {
          calories: acc.calories + logged.calories,
          proteinG: Math.round((acc.proteinG + logged.proteinG) * 10) / 10,
          carbsG: Math.round((acc.carbsG + logged.carbsG) * 10) / 10,
          fatsG: Math.round((acc.fatsG + logged.fatsG) * 10) / 10,
          hasLoggedFoods: true,
        };
      }
      if (meal.isCompleted && totalMacrosKcal > 0) {
        const mealKcal =
          meal.targetProteinG * 4 + meal.targetCarbsG * 4 + meal.targetFatsG * 9;
        return {
          calories: acc.calories + Math.round((mealKcal / totalMacrosKcal) * plan.targetCalories),
          proteinG: Math.round((acc.proteinG + meal.targetProteinG) * 10) / 10,
          carbsG: Math.round((acc.carbsG + meal.targetCarbsG) * 10) / 10,
          fatsG: Math.round((acc.fatsG + meal.targetFatsG) * 10) / 10,
          hasLoggedFoods: acc.hasLoggedFoods,
        };
      }
      return acc;
    },
    { calories: 0, proteinG: 0, carbsG: 0, fatsG: 0, hasLoggedFoods: false }
  );
}

function formatMacroNum(val) {
  const num = Number(val) || 0;
  return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(".", ",");
}

const sheetModalEl = document.getElementById("sheet-modal");

function openSheet(html, { showCloseButton = true } = {}) {
  sheetContentEl.innerHTML = html;
  sheetCloseEl.classList.toggle("hidden", !showCloseButton);
  sheetModalEl.style.transition = "";
  sheetModalEl.style.transform = "";
  sheetModalEl.scrollTop = 0;
  sheetBackdropEl.style.backgroundColor = "";
  sheetBackdropEl.classList.remove("hidden");
  sheetBackdropEl.setAttribute("aria-hidden", "false");
}

function closeSheet() {
  sheetModalEl.style.transition = "";
  sheetModalEl.style.transform = "";
  sheetBackdropEl.style.backgroundColor = "";
  sheetBackdropEl.classList.add("hidden");
  sheetBackdropEl.setAttribute("aria-hidden", "true");
}

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

const formatScaledAmount = (baseAmount, qty) => {
  const clean = String(baseAmount || "").trim();
  if (qty === 1) return clean;
  const qtyLabel = formatMacroNum(qty);
  return clean ? `${qtyLabel} × ${clean}` : `${qtyLabel}×`;
};

function openLogFoodSheet(meal, plan) {
  const library = Storage.getFoodLibrary();

  const addFoodAndSave = (baseFood, qty = 1, saveToLib = true) => {
    const id =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `food-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const multiplier = Math.max(0.1, Number(qty) || 1);
    const baseProteinG = round1(baseFood.proteinG);
    const baseCarbsG = round1(baseFood.carbsG);
    const baseFatsG = round1(baseFood.fatsG);
    const baseCalories =
      Math.round(Number(baseFood.calories)) ||
      Math.round(baseProteinG * 4 + baseCarbsG * 4 + baseFatsG * 9);

    const entry = {
      id,
      name: baseFood.name.trim(),
      amount: formatScaledAmount(baseFood.amount, multiplier),
      proteinG: round1(baseProteinG * multiplier),
      carbsG: round1(baseCarbsG * multiplier),
      fatsG: round1(baseFatsG * multiplier),
      calories: Math.round(baseCalories * multiplier),
    };

    meal.loggedFoods.push(entry);
    if (saveToLib) {
      Storage.saveFoodToLibrary({
        name: baseFood.name.trim(),
        amount: String(baseFood.amount || "").trim(),
        proteinG: baseProteinG,
        carbsG: baseCarbsG,
        fatsG: baseFatsG,
        calories: baseCalories,
      });
    }
    Storage.saveDailyPlan(plan);
    closeSheet();
    render();
  };

  const openSavedQuantityStep = (item) => {
    let qty = 1;
    const baseCalories =
      Math.round(Number(item.calories)) ||
      Math.round((Number(item.proteinG) || 0) * 4 + (Number(item.carbsG) || 0) * 4 + (Number(item.fatsG) || 0) * 9);

    const drawQty = () => {
      const scaledP = round1((Number(item.proteinG) || 0) * qty);
      const scaledC = round1((Number(item.carbsG) || 0) * qty);
      const scaledG = round1((Number(item.fatsG) || 0) * qty);
      const scaledKcal = Math.round(baseCalories * qty);
      const scaledAmount = formatScaledAmount(item.amount, qty);

      openSheet(`
        <h2 style="margin: 0 0 4px;">${escapeHtml(item.name)}</h2>
        <p class="screen-subtitle" style="margin-bottom: 14px;">
          ${scaledAmount ? `${escapeHtml(scaledAmount)} · ` : ""}Ajusta la cantidad para <strong>${MEAL_LABELS[meal.type]}</strong>
        </p>

        <div class="qty-stepper">
          <button type="button" id="qty-minus-btn" class="qty-btn" aria-label="Restar">−</button>
          <input id="qty-input" class="qty-input" type="number" step="any" min="0.1" value="${qty}">
          <button type="button" id="qty-plus-btn" class="qty-btn" aria-label="Sumar">+</button>
        </div>

        <div class="qty-chips">
          ${[0.5, 1, 1.5, 2, 3]
            .map(
              (preset) =>
                `<button type="button" class="day-chip ${qty === preset ? "selected" : ""}" data-qty-preset="${preset}">${formatMacroNum(preset)}×</button>`
            )
            .join("")}
        </div>

        <div class="card" style="background:var(--surface-subtle);box-shadow:none;margin:14px 0;">
          <div class="card-title-row" style="margin-bottom:6px;">
            <span style="font-size:0.86rem;font-weight:600;color:var(--muted);">Total a añadir</span>
            <span class="badge badge-warm">${scaledKcal} kcal</span>
          </div>
          <div class="food-lib-macros">
            <div class="food-lib-pill macro-protein">Proteínas<strong>${formatMacroNum(scaledP)} g</strong></div>
            <div class="food-lib-pill macro-carbs">Carbos<strong>${formatMacroNum(scaledC)} g</strong></div>
            <div class="food-lib-pill macro-fats">Grasas<strong>${formatMacroNum(scaledG)} g</strong></div>
          </div>
        </div>

        <button type="button" id="qty-confirm-btn" class="btn btn-primary full-width" style="margin-bottom:8px;">
          Añadir (${formatMacroNum(qty)}×) a ${MEAL_LABELS[meal.type]}
        </button>
        <button type="button" id="qty-back-btn" class="btn btn-ghost full-width" style="margin-bottom:6px;">
          ← Volver a la lista
        </button>
      `);

      document.getElementById("qty-minus-btn").addEventListener("click", () => {
        qty = Math.max(0.5, Math.round((qty - 0.5) * 10) / 10);
        drawQty();
      });

      document.getElementById("qty-plus-btn").addEventListener("click", () => {
        qty = Math.round((qty + 0.5) * 10) / 10;
        drawQty();
      });

      document.getElementById("qty-input").addEventListener("change", (e) => {
        const val = Number(e.target.value);
        if (Number.isFinite(val) && val > 0) {
          qty = Math.round(val * 100) / 100;
          drawQty();
        }
      });

      sheetContentEl.querySelectorAll("button[data-qty-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          qty = Number(btn.dataset.qtyPreset);
          drawQty();
        });
      });

      document.getElementById("qty-confirm-btn").addEventListener("click", () => {
        addFoodAndSave(item, qty, false);
      });

      document.getElementById("qty-back-btn").addEventListener("click", () => {
        openLogFoodSheet(meal, plan);
      });
    };

    drawQty();
  };

  const mealLibrary = Storage.getMealLibrary();
  let mealsExpanded = false;
  let foodsExpanded = false;
  let mealSearch = "";
  let foodSearch = "";

  const drawPicker = () => {
    const mealTerm = mealSearch.trim().toLowerCase();
    const filteredMeals = mealTerm
      ? mealLibrary.filter((m) => m.name.toLowerCase().includes(mealTerm))
      : mealLibrary;

    const foodTerm = foodSearch.trim().toLowerCase();
    const filteredFoods = foodTerm
      ? library.filter((it) => it.name.toLowerCase().includes(foodTerm))
      : library;

    const mealsBodyHtml = mealLibrary.length
      ? `
        ${
          mealLibrary.length > 5
            ? `<input id="picker-meal-search" class="picker-search" type="search" placeholder="Buscar comida…" value="${escapeHtml(mealSearch)}">`
            : ""
        }
        <div class="saved-food-list">
          ${
            filteredMeals.length
              ? filteredMeals
                  .map(
                    (m) => `
                  <button type="button" class="saved-food-btn saved-meal-btn" data-saved-meal-id="${escapeHtml(m.id)}">
                    <div class="picker-item-head">
                      <strong>${escapeHtml(m.name)}</strong>
                      <span class="badge badge-warm">${m.totalCalories} kcal</span>
                    </div>
                    <span>Prot ${formatMacroNum(m.totalProteinG)}g · Carb ${formatMacroNum(m.totalCarbsG)}g · Gras ${formatMacroNum(m.totalFatsG)}g · ${m.items.length} alim.</span>
                  </button>`
                  )
                  .join("")
              : `<p class="screen-subtitle" style="margin:6px 0 0;">Sin resultados para "${escapeHtml(mealSearch)}".</p>`
          }
        </div>
      `
      : `<p class="screen-subtitle" style="margin:8px 0 0;">Aún no tienes comidas guardadas.</p>`;

    const foodsBodyHtml = library.length
      ? `
        ${
          library.length > 5
            ? `<input id="picker-food-search" class="picker-search" type="search" placeholder="Buscar alimento…" value="${escapeHtml(foodSearch)}">`
            : ""
        }
        <div class="saved-food-list">
          ${
            filteredFoods.length
              ? filteredFoods
                  .map((item) => {
                    const origIdx = library.indexOf(item);
                    return `
                  <button type="button" class="saved-food-btn" data-saved-idx="${origIdx}">
                    <div class="picker-item-head">
                      <strong>${escapeHtml(item.name)}${item.amount ? ` · ${escapeHtml(item.amount)}` : ""}</strong>
                      <span class="badge">${item.calories} kcal</span>
                    </div>
                    <span>Prot ${formatMacroNum(item.proteinG)}g · Carb ${formatMacroNum(item.carbsG)}g · Gras ${formatMacroNum(item.fatsG)}g</span>
                  </button>`;
                  })
                  .join("")
              : `<p class="screen-subtitle" style="margin:6px 0 0;">Sin resultados para "${escapeHtml(foodSearch)}".</p>`
          }
        </div>
      `
      : `<p class="screen-subtitle" style="margin:8px 0 0;">Aún no tienes alimentos guardados.</p>`;

    openSheet(`
      <h2 style="margin: 0 0 4px;">Añadir a ${MEAL_LABELS[meal.type]}</h2>
      <p class="screen-subtitle" style="margin-bottom: 14px;">Elige entre tus comidas o alimentos guardados.</p>

      <div class="picker-section">
        <button type="button" id="picker-toggle-meals" class="collapsible-header picker-section-toggle" aria-expanded="${mealsExpanded}">
          <span class="collapsible-title">
            <strong>🍽️ Comidas</strong>
            <span class="badge badge-muted">${mealLibrary.length}</span>
          </span>
          <span class="collapsible-chevron">${mealsExpanded ? "▾" : "▸"}</span>
        </button>
        ${mealsExpanded ? `<div class="picker-section-body">${mealsBodyHtml}</div>` : ""}
      </div>

      <div class="picker-section">
        <button type="button" id="picker-toggle-foods" class="collapsible-header picker-section-toggle" aria-expanded="${foodsExpanded}">
          <span class="collapsible-title">
            <strong>🥗 Alimentos</strong>
            <span class="badge badge-muted">${library.length}</span>
          </span>
          <span class="collapsible-chevron">${foodsExpanded ? "▾" : "▸"}</span>
        </button>
        ${foodsExpanded ? `<div class="picker-section-body">${foodsBodyHtml}</div>` : ""}
      </div>

      <button type="button" id="picker-go-foods-tab" class="btn btn-secondary full-width" style="margin-top:6px;margin-bottom:8px;">
        Crear o editar en Alimentos
      </button>
    `);

    document.getElementById("picker-toggle-meals").addEventListener("click", () => {
      mealsExpanded = !mealsExpanded;
      drawPicker();
    });

    document.getElementById("picker-toggle-foods").addEventListener("click", () => {
      foodsExpanded = !foodsExpanded;
      drawPicker();
    });

    const mealSearchInput = document.getElementById("picker-meal-search");
    if (mealSearchInput) {
      mealSearchInput.addEventListener("input", (e) => {
        const pos = e.target.selectionStart;
        mealSearch = e.target.value;
        drawPicker();
        const next = document.getElementById("picker-meal-search");
        if (next) {
          next.focus();
          if (pos !== null) next.setSelectionRange(pos, pos);
        }
      });
    }

    const foodSearchInput = document.getElementById("picker-food-search");
    if (foodSearchInput) {
      foodSearchInput.addEventListener("input", (e) => {
        const pos = e.target.selectionStart;
        foodSearch = e.target.value;
        drawPicker();
        const next = document.getElementById("picker-food-search");
        if (next) {
          next.focus();
          if (pos !== null) next.setSelectionRange(pos, pos);
        }
      });
    }

    document.getElementById("picker-go-foods-tab").addEventListener("click", () => {
      closeSheet();
      state.tab = "foods";
      render();
    });

    sheetContentEl.querySelectorAll("button[data-saved-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const template = mealLibrary.find((m) => m.id === btn.dataset.savedMealId);
        if (!template) return;
        template.items.forEach((it) => {
          const multiplier = Math.max(0.1, Number(it.qty) || 1);
          const id =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `food-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          meal.loggedFoods.push({
            id,
            name: it.name,
            amount: formatScaledAmount(it.amount, multiplier),
            proteinG: round1((Number(it.proteinG) || 0) * multiplier),
            carbsG: round1((Number(it.carbsG) || 0) * multiplier),
            fatsG: round1((Number(it.fatsG) || 0) * multiplier),
            calories: Math.round((Number(it.calories) || 0) * multiplier),
          });
        });
        Storage.saveDailyPlan(plan);
        closeSheet();
        render();
      });
    });

    sheetContentEl.querySelectorAll("button[data-saved-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = library[Number(btn.dataset.savedIdx)];
        if (item) openSavedQuantityStep(item);
      });
    });
  };

  drawPicker();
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

function formatFirebaseAuthError(err) {
  const code = err?.code || "";
  if (code.includes("invalid-credential") || code.includes("wrong-password")) {
    return "Correo o contraseña incorrectos.";
  }
  if (code.includes("email-already-in-use")) {
    return "Ese correo ya está registrado. Prueba a iniciar sesión.";
  }
  if (code.includes("weak-password")) {
    return "La contraseña debe tener al menos 6 caracteres.";
  }
  if (code.includes("invalid-email")) {
    return "El correo no parece válido.";
  }
  if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) {
    return "Inicio de sesión cancelado.";
  }
  if (code.includes("account-exists-with-different-credential")) {
    return "Ya existe una cuenta con ese correo usando otro método de acceso.";
  }
  if (code.includes("unauthorized-domain")) {
    return "Este dominio no está autorizado en Firebase Authentication.";
  }
  return err?.message || "No se pudo completar la operación.";
}

const GOOGLE_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.83z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.27a12 12 0 0 0 0 10.8l4.01-3.1z"/><path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.6l4.01 3.1c.95-2.84 3.6-4.95 6.72-4.95z"/></svg>`;

function openAuthSheet(mode = "login") {
  let activeMode = mode;

  const draw = () => {
    const isLogin = activeMode === "login";
    openSheet(`
      <h2 style="margin: 0 0 4px;">${isLogin ? "Iniciar sesión" : "Crear cuenta"}</h2>
      <p class="screen-subtitle" style="margin-bottom: 12px;">
        Sincroniza tu dieta, alimentos y evolución en la nube con Firebase.
      </p>
      <button type="button" id="auth-google-btn" class="btn btn-google full-width">
        ${GOOGLE_ICON_SVG}
        <span>Continuar con Google</span>
      </button>
      <div class="auth-divider"><span>o con tu correo</span></div>
      <form id="auth-form">
        <div class="field">
          <label for="auth-email">Correo electrónico</label>
          <input id="auth-email" type="email" autocomplete="email" placeholder="tu@correo.com" required>
        </div>
        <div class="field">
          <label for="auth-password">Contraseña</label>
          <input id="auth-password" type="password" autocomplete="${isLogin ? "current-password" : "new-password"}" placeholder="Mínimo 6 caracteres" minlength="6" required>
        </div>
        <p id="auth-feedback" class="screen-subtitle" style="margin-bottom: 10px;"></p>
        <button type="submit" id="auth-submit-btn" class="btn btn-primary full-width" style="margin-bottom: 8px;">
          ${isLogin ? "Entrar" : "Registrarme"}
        </button>
        ${
          isLogin
            ? `<button type="button" id="auth-reset-btn" class="btn btn-ghost full-width" style="margin-bottom: 6px;">¿Olvidaste tu contraseña?</button>`
            : ""
        }
        <button type="button" id="auth-switch-btn" class="btn btn-secondary full-width" style="margin-bottom: 8px;">
          ${isLogin ? "No tengo cuenta · Crear cuenta" : "Ya tengo cuenta · Iniciar sesión"}
        </button>
      </form>
    `);

    document.getElementById("auth-google-btn")?.addEventListener("click", async () => {
      const btn = document.getElementById("auth-google-btn");
      const feedback = document.getElementById("auth-feedback");
      btn.disabled = true;
      feedback.textContent = "Conectando con Google…";
      try {
        const user = await FirebaseService.signInWithGoogle(Storage.getSettings());
        if (user) {
          state.cloudUser = user;
          closeSheet();
          render();
        }
      } catch (err) {
        feedback.textContent = formatFirebaseAuthError(err);
        btn.disabled = false;
      }
    });

    document.getElementById("auth-switch-btn").addEventListener("click", () => {
      activeMode = isLogin ? "signup" : "login";
      draw();
    });

    document.getElementById("auth-reset-btn")?.addEventListener("click", async () => {
      const email = document.getElementById("auth-email").value.trim();
      const feedback = document.getElementById("auth-feedback");
      if (!email) {
        feedback.textContent = "Escribe tu correo arriba para enviarte el enlace.";
        return;
      }
      try {
        await FirebaseService.resetPassword(Storage.getSettings(), email);
        feedback.textContent = "Te hemos enviado un correo para restablecer la contraseña.";
      } catch (err) {
        feedback.textContent = formatFirebaseAuthError(err);
      }
    });

    document.getElementById("auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("auth-email").value.trim();
      const password = document.getElementById("auth-password").value;
      const feedback = document.getElementById("auth-feedback");
      const btn = document.getElementById("auth-submit-btn");
      btn.disabled = true;
      feedback.textContent = isLogin ? "Iniciando sesión…" : "Creando cuenta…";
      try {
        const settings = Storage.getSettings();
        if (isLogin) {
          await FirebaseService.signIn(settings, email, password);
        } else {
          const user = await FirebaseService.signUp(settings, email, password);
          // Upload existing local data immediately to the new account
          const snap = Storage.exportSnapshot();
          if (snap.profile || snap.foodLibrary.length) {
            await FirebaseService.saveState(settings, user.uid, snap);
          }
        }
        closeSheet();
      } catch (err) {
        feedback.textContent = formatFirebaseAuthError(err);
        btn.disabled = false;
      }
    });
  };

  draw();
}

function openSettingsSheet() {
  const settings = Storage.getSettings();
  const hasGemini = GeminiService.isConfigured(settings);
  const user = state.cloudUser;

  openSheet(`
    <h2 style="margin: 0 0 6px;">Ajustes</h2>
    <p class="screen-subtitle" style="margin-bottom:12px;">
      Cuenta en la nube y configuración de Gemini.
    </p>

    <div style="margin-bottom:14px;">
      <h3 class="sheet-section-title">
        Cuenta (Firebase)
        ${user ? '<span class="badge">Conectada</span>' : '<span class="badge badge-muted">Sin sesión</span>'}
      </h3>
      ${
        user
          ? `
        <p class="screen-subtitle" style="margin:0 0 8px;">
          ${escapeHtml(user.email || "Usuario")} · ${state.cloudSyncStatus === "syncing" ? "Sincronizando…" : state.cloudSyncStatus === "error" ? "Error de sync" : "Sincronizado"}
        </p>
        <div style="display:flex;gap:8px;margin-bottom:8px;">
          <button type="button" id="firebase-sync-btn" class="btn btn-secondary" style="flex:1;">Sincronizar</button>
          <button type="button" id="firebase-logout-btn" class="btn btn-danger-ghost" style="border:1px solid var(--border);border-radius:12px;">Cerrar sesión</button>
        </div>
      `
          : `
        <button type="button" id="open-auth-btn" class="btn btn-primary full-width" style="margin-bottom:6px;">
          Iniciar sesión o crear cuenta
        </button>
      `
      }
    </div>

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

      <details style="margin: 10px 0;">
        <summary style="cursor:pointer;font-size:0.84rem;color:var(--muted);font-weight:600;">Configuración Firebase avanzada</summary>
        <div class="field" style="margin-top:8px;">
          <label for="set-firebase-json">Sobrescribir firebaseConfig JSON (opcional)</label>
          <textarea id="set-firebase-json" rows="3" placeholder="Por defecto: midietista-e5740">${escapeHtml(settings.firebaseConfigJSON)}</textarea>
        </div>
      </details>

      <div id="settings-feedback" class="screen-subtitle" style="margin-bottom:10px;"></div>
      <button type="submit" class="btn btn-primary full-width" style="margin-bottom:8px;">Guardar ajustes</button>
    </form>
  `);

  document.getElementById("open-auth-btn")?.addEventListener("click", () => openAuthSheet("login"));

  document.getElementById("firebase-logout-btn")?.addEventListener("click", async () => {
    await FirebaseService.signOut();
    closeSheet();
    render();
  });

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
      await FirebaseService.saveState(
        Storage.getSettings(),
        state.cloudUser.uid,
        Storage.exportSnapshot()
      );
      state.cloudSyncStatus = "synced";
      feedback.textContent = "Datos sincronizados con Firestore.";
    } catch (err) {
      state.cloudSyncStatus = "error";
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
  appHeaderEl.classList.add("hidden");
  tabBarEl.classList.add("hidden");
  const hasSavedPlan = Boolean(profile && latestCheckIn);
  const savedKcal = hasSavedPlan
    ? Storage.getCustomBaseCalories() ?? latestCheckIn.calculatedDailyCalories
    : null;

  if (hasSavedPlan) {
    const greetingName = profile.name ? `, ${escapeHtml(profile.name)}` : "";
    appEl.innerHTML = `
      <section class="welcome-screen">
        <div class="welcome-logo"><img src="./icons/icon-192.png" alt="MiDietista"></div>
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
      <div class="welcome-logo"><img src="./icons/icon-192.png" alt="MiDietista"></div>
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
      <button type="button" id="welcome-login-btn" class="btn btn-ghost full-width" style="margin-top: 8px;">
        ¿Ya tienes cuenta? Iniciar sesión
      </button>
      <p class="welcome-note">Tus datos se guardan solo en tu dispositivo · Menos de 1 minuto</p>
    </section>
  `;

  document.getElementById("welcome-login-btn")?.addEventListener("click", () => {
    openAuthSheet("login");
  });

  document.getElementById("welcome-start-btn").addEventListener("click", () => {
    state.onboardingError = "";
    state.onboardingStep = 1;
    state.view = "onboarding";
    render();
  });
}

function renderOnboarding() {
  appHeaderEl.classList.add("hidden");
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

function renderDateNavBar(dateKey) {
  const isToday = dateKey === getDateKey(new Date());
  return `
    <div class="date-nav" aria-label="Navegar entre días">
      <button type="button" id="date-prev-btn" class="date-nav-btn" aria-label="Día anterior">‹</button>
      <span class="date-nav-label">${escapeHtml(formatDateNavLabel(dateKey))}</span>
      <button type="button" id="date-next-btn" class="date-nav-btn" aria-label="Día siguiente" ${isToday ? "disabled" : ""}>›</button>
    </div>
  `;
}

function getProfileInitials(name) {
  const clean = String(name || "").trim();
  if (!clean) return "👤";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 1).toUpperCase();
}

function renderProfileAvatarInner(profile) {
  const photoURL = state.cloudUser?.photoURL;
  const initials = escapeHtml(getProfileInitials(profile?.name || state.cloudUser?.displayName));
  if (photoURL) {
    return `<img src="${escapeHtml(photoURL)}" alt="Foto de perfil" class="profile-avatar-img" referrerpolicy="no-referrer" onerror="this.remove();">`;
  }
  return `<span>${initials}</span>`;
}

function openProfileSheet(profile, latestCheckIn, checkIns, plan) {
  const ageYears = profile.getAge();
  const heightM = profile.heightCm > 0 ? profile.heightCm / 100 : 0;
  const bmi =
    heightM > 0 && latestCheckIn?.weightKg
      ? round1(latestCheckIn.weightKg / (heightM * heightM))
      : null;

  const firstCheckIn = checkIns.length >= 2 ? checkIns[0] : null;
  const weightDelta =
    firstCheckIn && latestCheckIn
      ? round1(latestCheckIn.weightKg - firstCheckIn.weightKg)
      : null;
  const waistDelta =
    firstCheckIn && latestCheckIn
      ? round1(latestCheckIn.waistCm - firstCheckIn.waistCm)
      : null;

  const statItems = [
    {
      label: "Peso",
      value: latestCheckIn ? `${formatMacroNum(latestCheckIn.weightKg)} kg` : "—",
      delta:
        weightDelta !== null && weightDelta !== 0
          ? `${weightDelta > 0 ? "+" : ""}${formatMacroNum(weightDelta)} kg`
          : "",
    },
    {
      label: "Altura",
      value: profile.heightCm ? `${profile.heightCm} cm` : "—",
    },
    {
      label: "IMC",
      value: bmi !== null ? formatMacroNum(bmi) : "—",
    },
    {
      label: "Cintura",
      value: latestCheckIn ? `${formatMacroNum(latestCheckIn.waistCm)} cm` : "—",
      delta:
        waistDelta !== null && waistDelta !== 0
          ? `${waistDelta > 0 ? "+" : ""}${formatMacroNum(waistDelta)} cm`
          : "",
    },
  ];

  if (latestCheckIn?.calculatedBodyFatPct != null) {
    statItems.push({
      label: "% Grasa",
      value: `${formatMacroNum(latestCheckIn.calculatedBodyFatPct)}%`,
    });
  }
  if (latestCheckIn?.neckCm != null) {
    statItems.push({ label: "Cuello", value: `${formatMacroNum(latestCheckIn.neckCm)} cm` });
  }
  if (latestCheckIn?.hipCm != null) {
    statItems.push({ label: "Cadera", value: `${formatMacroNum(latestCheckIn.hipCm)} cm` });
  }
  if (latestCheckIn?.chestCm != null) {
    statItems.push({ label: "Pecho", value: `${formatMacroNum(latestCheckIn.chestCm)} cm` });
  }
  if (latestCheckIn?.quadsCm != null) {
    statItems.push({ label: "Cuádriceps", value: `${formatMacroNum(latestCheckIn.quadsCm)} cm` });
  }
  if (latestCheckIn?.bicepsCm != null) {
    statItems.push({ label: "Bíceps", value: `${formatMacroNum(latestCheckIn.bicepsCm)} cm` });
  }

  const sexLabel = profile.sex === Sex.MALE ? "Hombre" : "Mujer";
  const allergiesText = profile.allergiesAndRestrictions?.length
    ? profile.allergiesAndRestrictions.join(", ")
    : "Ninguna";
  const customBase = Storage.getCustomBaseCalories();
  const baseCalories = customBase ?? latestCheckIn?.calculatedDailyCalories ?? plan?.targetCalories ?? 0;
  const lastDateLabel = latestCheckIn
    ? formatDateShort(latestCheckIn.date instanceof Date ? latestCheckIn.date : new Date(latestCheckIn.date))
    : "";

  openSheet(`
    <div class="profile-sheet-head">
      <div class="profile-avatar-lg">${renderProfileAvatarInner(profile)}</div>
      <div style="min-width:0;">
        <h2 style="margin:0 0 2px;">${escapeHtml(profile.name || state.cloudUser?.displayName || "Tu perfil")}</h2>
        ${
          state.cloudUser?.email
            ? `<p class="screen-subtitle" style="margin:0 0 4px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(state.cloudUser.email)}</p>`
            : ""
        }
        <span class="badge">${GOAL_LABELS[profile.goal]}</span>
      </div>
    </div>

    <div class="ctx-block">
      <h3 class="sheet-section-title" style="margin-top:0;">
        Medidas de seguimiento
        ${lastDateLabel ? `<span class="badge badge-muted">${escapeHtml(lastDateLabel)}</span>` : ""}
      </h3>
      <div class="profile-stats-grid">
        ${statItems
          .map(
            (st) => `
          <div class="profile-stat-card">
            <span class="profile-stat-label">${escapeHtml(st.label)}</span>
            <span class="profile-stat-value">${escapeHtml(st.value)}</span>
            ${st.delta ? `<span class="profile-stat-delta">${escapeHtml(st.delta)}</span>` : ""}
          </div>`
          )
          .join("")}
      </div>
    </div>

    <div class="ctx-block">
      <h3 class="sheet-section-title" style="margin-top:0;">Datos de tu plan</h3>
      <div class="ctx-row">
        <span>Edad y sexo</span>
        <strong>${ageYears} años · ${sexLabel}</strong>
      </div>
      <div class="ctx-row">
        <span>Actividad</span>
        <strong>${ACTIVITY_LABELS[profile.activityLevel]}</strong>
      </div>
      <div class="ctx-row">
        <span>Días de entreno / semana</span>
        <strong>${profile.trainingDaysPerWeek || 0}</strong>
      </div>
      <div class="ctx-row">
        <span>Alergias / restricciones</span>
        <strong>${escapeHtml(allergiesText)}</strong>
      </div>
      <div class="ctx-row">
        <span>Calorías base (descanso)</span>
        <strong>${baseCalories ? `${baseCalories} kcal` : "—"}</strong>
      </div>
      ${
        plan
          ? `<div class="ctx-row">
              <span>Objetivo del día</span>
              <strong>${plan.targetCalories} kcal</strong>
            </div>`
          : ""
      }
      <div class="ctx-row">
        <span>Check-ins registrados</span>
        <strong>${checkIns.length}</strong>
      </div>
    </div>

    <button type="button" id="profile-go-evolution-btn" class="btn btn-primary full-width" style="margin-top:8px;">
      Ver o actualizar medidas en Evolución
    </button>
  `);

  document.getElementById("profile-go-evolution-btn")?.addEventListener("click", () => {
    closeSheet();
    state.tab = "evolution";
    render();
  });
}

function renderTodayTab(profile, plan, dateKey) {
  const headerHtml = `
    <div class="screen-header">
      <div class="profile-greeting">
        <button type="button" id="open-profile-btn" class="profile-avatar-btn" aria-label="Ver perfil y medidas">
          ${renderProfileAvatarInner(profile)}
        </button>
        <div>
          <h1>Hola${profile.name ? `, ${escapeHtml(profile.name)}` : ""}</h1>
          <p class="screen-subtitle">${plan ? `${plan.meals.filter((m) => m.isCompleted || m.loggedFoods.length > 0).length}/5 comidas` : "Sin registro"}</p>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <span class="badge">${GOAL_LABELS[profile.goal]}</span>
      </div>
    </div>
    ${renderDateNavBar(dateKey)}
  `;

  if (!plan) {
    return `
      ${headerHtml}
      <section class="card empty-day-card">
        <h3>Sin registro para este día</h3>
        <p>No guardaste comidas ni entrenamiento el ${escapeHtml(formatDateShort(parseDateKey(dateKey)))}.</p>
        <button type="button" id="create-past-day-btn" class="btn btn-primary">Registrar este día</button>
      </section>
    `;
  }

  const consumed = calculateConsumedTotals(plan);
  const progressPct = Math.min(100, Math.round((consumed.calories / plan.targetCalories) * 100));
  const workout = getWorkoutForDate(plan.date);
  const isToday = dateKey === getDateKey(new Date());

  const totalMacrosKcal =
    plan.targetProteinG * 4 + plan.targetCarbsG * 4 + plan.targetFatsG * 9;

  const mealCards = plan.meals
    .map((meal) => {
      const eq = getMealMacroEquivalents(meal, profile.allergiesAndRestrictions);
      const logged = meal.getLoggedTotals();
      const hasLogged = meal.loggedFoods.length > 0;
      const mealMacrosKcal =
        meal.targetProteinG * 4 + meal.targetCarbsG * 4 + meal.targetFatsG * 9;
      const mealTargetKcal =
        totalMacrosKcal > 0
          ? Math.round((mealMacrosKcal / totalMacrosKcal) * plan.targetCalories)
          : Math.round(mealMacrosKcal);
      const kcalDiff = logged.calories - mealTargetKcal;
      const isOver = hasLogged && kcalDiff > Math.max(25, mealTargetKcal * 0.05);
      const diffLabel = hasLogged
        ? kcalDiff > 0
          ? `+${kcalDiff} kcal`
          : kcalDiff < 0
            ? `Faltan ${Math.abs(kcalDiff)} kcal`
            : "En objetivo"
        : "";
      const isMealExpanded = Boolean(state.expandedMeals[meal.id]);
      const loggedHtml = hasLogged
        ? `
        <div class="logged-foods">
          <div class="logged-foods-header">
            <span>Registrado (${meal.loggedFoods.length}) · ${escapeHtml(diffLabel)}</span>
            <span>${logged.calories} / ${mealTargetKcal} kcal</span>
          </div>
          ${meal.loggedFoods
            .map(
              (f) => `
            <div class="logged-food-item">
              <div>
                <strong>${escapeHtml(f.name)}</strong>${f.amount ? ` · ${escapeHtml(f.amount)}` : ""}
                <span class="logged-food-meta">${f.calories} kcal · Prot ${formatMacroNum(f.proteinG)}g · Carb ${formatMacroNum(f.carbsG)}g · Gras ${formatMacroNum(f.fatsG)}g</span>
              </div>
              <button type="button" class="logged-food-del" data-del-meal-id="${escapeHtml(meal.id)}" data-del-food-id="${escapeHtml(f.id)}" aria-label="Eliminar alimento">×</button>
            </div>`
            )
            .join("")}
        </div>
      `
        : "";

      const pPct = meal.targetProteinG > 0 ? Math.min(100, Math.round((logged.proteinG / meal.targetProteinG) * 100)) : 0;
      const cPct = meal.targetCarbsG > 0 ? Math.min(100, Math.round((logged.carbsG / meal.targetCarbsG) * 100)) : 0;
      const fPct = meal.targetFatsG > 0 ? Math.min(100, Math.round((logged.fatsG / meal.targetFatsG) * 100)) : 0;

      return `
      <article class="card meal-card ${meal.isCompleted ? "completed" : ""}">
        <button type="button" class="collapsible-header meal-card-toggle" data-toggle-meal-id="${escapeHtml(meal.id)}" aria-expanded="${isMealExpanded}">
          <span class="collapsible-title">
            <h3>${MEAL_LABELS[meal.type]}</h3>
            ${meal.isCompleted ? `<span class="meal-done-dot" aria-label="Realizada">✓</span>` : ""}
          </span>
          <span class="meal-header-badges">
            <span class="badge ${isOver ? "badge-danger" : "badge-warm"}">
              ${hasLogged ? `${logged.calories} / ${mealTargetKcal} kcal` : `~${mealTargetKcal} kcal`}
            </span>
            <span class="collapsible-chevron">${isMealExpanded ? "▾" : "▸"}</span>
          </span>
        </button>
        ${
          isMealExpanded
            ? `
        <div class="meal-card-body">
          <div class="meal-macro-list">
            <div class="meal-macro-row macro-protein">
              <div class="meal-macro-head">
                <span>Proteínas</span>
                <strong>${hasLogged ? `${formatMacroNum(logged.proteinG)} / ${meal.targetProteinG} g` : `${meal.targetProteinG} g`}</strong>
              </div>
              ${hasLogged ? `<div class="mini-progress-track"><div class="mini-progress-fill fill-protein" style="width:${pPct}%"></div></div>` : ""}
              ${eq.protein ? `<div class="meal-macro-hint">${escapeHtml(eq.protein)}</div>` : ""}
            </div>
            <div class="meal-macro-row macro-carbs">
              <div class="meal-macro-head">
                <span>Carbos</span>
                <strong>${hasLogged ? `${formatMacroNum(logged.carbsG)} / ${meal.targetCarbsG} g` : `${meal.targetCarbsG} g`}</strong>
              </div>
              ${hasLogged ? `<div class="mini-progress-track"><div class="mini-progress-fill fill-carbs" style="width:${cPct}%"></div></div>` : ""}
              ${eq.carbs ? `<div class="meal-macro-hint">${escapeHtml(eq.carbs)}</div>` : ""}
            </div>
            <div class="meal-macro-row macro-fats">
              <div class="meal-macro-head">
                <span>Grasas</span>
                <strong>${hasLogged ? `${formatMacroNum(logged.fatsG)} / ${meal.targetFatsG} g` : `${meal.targetFatsG} g`}</strong>
              </div>
              ${hasLogged ? `<div class="mini-progress-track"><div class="mini-progress-fill fill-fats" style="width:${fPct}%"></div></div>` : ""}
              ${eq.fats ? `<div class="meal-macro-hint">${escapeHtml(eq.fats)}</div>` : ""}
            </div>
            ${
              eq.produce
                ? `
            <div class="meal-macro-row macro-produce">
              <div class="meal-macro-head">
                <span>${eq.produce.label === "Verdura" ? "🥦 Verdura" : "🍎 Fruta"}</span>
                <strong>${escapeHtml(eq.produce.amount)}</strong>
              </div>
              <div class="meal-macro-hint">${escapeHtml(eq.produce.hint)}</div>
            </div>`
                : ""
            }
          </div>
          ${loggedHtml}
          <div class="meal-actions">
            <label class="check-label">
              <input type="checkbox" data-meal-id="${escapeHtml(meal.id)}" ${meal.isCompleted ? "checked" : ""}>
              Realizada
            </label>
            <div class="meal-action-buttons">
              <button type="button" class="btn btn-primary btn-sm" data-log-meal-id="${escapeHtml(meal.id)}">
                + Alimento
              </button>
              <button type="button" class="btn btn-warm-outline btn-sm" data-suggest-meal-id="${escapeHtml(meal.id)}">
                ${meal.lastSuggestedRecipeJSON ? "Ver idea" : "Sugerir idea"}
              </button>
            </div>
          </div>
        </div>`
            : ""
        }
      </article>
    `;
    })
    .join("");

  const showConsumedMacros = consumed.hasLoggedFoods || consumed.calories > 0;
  const remainingKcal = plan.targetCalories - consumed.calories;
  const remainingLabel =
    remainingKcal > 0
      ? `Restan ${remainingKcal} kcal`
      : remainingKcal < 0
        ? `+${Math.abs(remainingKcal)} kcal sobre objetivo`
        : "¡Objetivo calórico completado!";
  const dailyPPct = plan.targetProteinG > 0 ? Math.min(100, Math.round((consumed.proteinG / plan.targetProteinG) * 100)) : 0;
  const dailyCPct = plan.targetCarbsG > 0 ? Math.min(100, Math.round((consumed.carbsG / plan.targetCarbsG) * 100)) : 0;
  const dailyFPct = plan.targetFatsG > 0 ? Math.min(100, Math.round((consumed.fatsG / plan.targetFatsG) * 100)) : 0;

  return `
    ${headerHtml}

    <section class="card hero-card">
      <div class="hero-accent-strip" aria-hidden="true"></div>
      <div class="hero-card-body">
        <div class="kcal-hero">
          <span class="value">${consumed.calories} <small>kcal</small></span>
          <span class="goal">de ${plan.targetCalories} kcal</span>
        </div>
        <p class="kcal-remaining">${remainingLabel}</p>
        <div class="progress-track">
          <div class="progress-fill" style="width: ${progressPct}%"></div>
        </div>
        <div class="macro-pills">
          <div class="macro-pill macro-protein">
            <span>Proteínas</span>
            <strong>${showConsumedMacros ? `${formatMacroNum(consumed.proteinG)}/${plan.targetProteinG}` : plan.targetProteinG} g</strong>
            <div class="mini-progress-track"><div class="mini-progress-fill fill-protein" style="width:${dailyPPct}%"></div></div>
          </div>
          <div class="macro-pill macro-carbs">
            <span>Carbos</span>
            <strong>${showConsumedMacros ? `${formatMacroNum(consumed.carbsG)}/${plan.targetCarbsG}` : plan.targetCarbsG} g</strong>
            <div class="mini-progress-track"><div class="mini-progress-fill fill-carbs" style="width:${dailyCPct}%"></div></div>
          </div>
          <div class="macro-pill macro-fats">
            <span>Grasas</span>
            <strong>${showConsumedMacros ? `${formatMacroNum(consumed.fatsG)}/${plan.targetFatsG}` : plan.targetFatsG} g</strong>
            <div class="mini-progress-track"><div class="mini-progress-fill fill-fats" style="width:${dailyFPct}%"></div></div>
          </div>
        </div>
        <button type="button" id="open-diet-context-btn" class="context-link-btn">
          ℹ️ Ver objetivo y cómo se calcula mi dieta
        </button>
      </div>
    </section>

    <section class="card toggle-card">
      <div class="toggle-row">
        <div>
          <span class="toggle-label">${isToday ? "¿Hoy entrenas?" : "¿Entrenaste este día?"}</span>
          <span class="toggle-hint">
            ${
              plan.isTrainingDay
                ? plan.loggedWorkouts.length > 0
                  ? `${plan.loggedWorkouts.length} deporte${plan.loggedWorkouts.length === 1 ? "" : "s"} · +${plan.getBurnedCalories()} kcal en carbos`
                  : "Día activo (+250 kcal por defecto)"
                : "Día de descanso (kcal base)"
            }
          </span>
        </div>
        <label class="switch" aria-label="Día de entrenamiento">
          <input id="training-toggle" type="checkbox" ${plan.isTrainingDay ? "checked" : ""}>
          <span class="slider"></span>
        </label>
      </div>
      ${
        plan.isTrainingDay
          ? `
        <div class="sport-summary-row">
          <div class="sport-chip-list">
            ${
              plan.loggedWorkouts.length > 0
                ? plan.loggedWorkouts
                    .map(
                      (w) =>
                        `<span class="badge">${escapeHtml(w.name)} · ${w.caloriesBurned} kcal</span>`
                    )
                    .join("")
                : `<span class="screen-subtitle">Sin deportes específicos seleccionados</span>`
            }
          </div>
          <button type="button" id="pick-day-sports-btn" class="btn btn-secondary btn-sm">
            ${plan.loggedWorkouts.length > 0 ? "Editar" : "Elegir deportes"}
          </button>
        </div>
      `
          : ""
      }
    </section>

    <section class="card water-card">
      <div class="card-title-row" style="margin-bottom:2px;">
        <h3>💧 ${isToday ? "Agua de hoy" : "Agua del día"}</h3>
        <span class="badge water-badge">${(plan.waterGlasses || 0) * 250} / 2000 ml</span>
      </div>
      <div class="water-glasses-row" role="group" aria-label="Vasos de agua de 250 ml">
        ${Array.from({ length: 8 }, (_, idx) => {
          const glassNum = idx + 1;
          const filled = glassNum <= (plan.waterGlasses || 0);
          return `<button type="button" class="water-glass-btn ${filled ? "filled" : ""}" data-water-glass="${glassNum}" aria-label="${glassNum} vaso${glassNum === 1 ? "" : "s"} (${glassNum * 250} ml)"></button>`;
        }).join("")}
      </div>
      <div class="water-controls">
        <span class="water-hint">${plan.waterGlasses || 0}/8 vasos · 250 ml cada vaso</span>
        <div class="water-step-btns">
          <button type="button" id="water-minus-btn" class="btn btn-secondary btn-xs" aria-label="Quitar 250 ml" ${(plan.waterGlasses || 0) <= 0 ? "disabled" : ""}>−250</button>
          <button type="button" id="water-plus-btn" class="btn btn-primary btn-xs" aria-label="Añadir 250 ml">+250 ml</button>
        </div>
      </div>
    </section>

    ${mealCards}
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

function openFoodLibraryEditorSheet(existingItem = null) {
  const isEditing = Boolean(existingItem);
  const item = existingItem || {
    name: "",
    amount: "",
    proteinG: 0,
    carbsG: 0,
    fatsG: 0,
    calories: "",
  };

  openSheet(`
    <form id="food-lib-form">
      <div class="editor-sheet-head">
        <div>
          <h2 style="margin: 0 0 2px;">${isEditing ? "Editar alimento" : "Nuevo alimento"}</h2>
          <p class="screen-subtitle" style="margin: 0;">Calorías vacías = auto.</p>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">
          ${isEditing ? "Guardar" : "Guardar"}
        </button>
      </div>
      <p id="fl-error" class="error-msg hidden" style="margin-bottom:8px;"></p>
      <div class="field-grid">
        <div class="field">
          <label for="fl-name">Alimento *</label>
          <input id="fl-name" type="text" value="${escapeHtml(item.name)}" placeholder="Ej: Pechuga de pollo" required>
        </div>
        <div class="field">
          <label for="fl-amount">Cantidad</label>
          <input id="fl-amount" type="text" value="${escapeHtml(item.amount)}" placeholder="Ej: 150 g">
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="fl-protein">Proteínas (g)</label>
          <input id="fl-protein" type="number" step="0.1" min="0" value="${escapeHtml(item.proteinG)}">
        </div>
        <div class="field">
          <label for="fl-carbs">Carbos (g)</label>
          <input id="fl-carbs" type="number" step="0.1" min="0" value="${escapeHtml(item.carbsG)}">
        </div>
        <div class="field">
          <label for="fl-fats">Grasas (g)</label>
          <input id="fl-fats" type="number" step="0.1" min="0" value="${escapeHtml(item.fatsG)}">
        </div>
        <div class="field">
          <label for="fl-kcal">Calorías (opcional)</label>
          <input id="fl-kcal" type="number" step="1" min="0" value="${escapeHtml(isEditing ? item.calories : "")}" placeholder="Auto">
        </div>
      </div>
    </form>
  `, { showCloseButton: false });

  document.getElementById("food-lib-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("fl-name").value.trim();
    if (!name) {
      const err = document.getElementById("fl-error");
      err.textContent = "Introduce el nombre del alimento.";
      err.classList.remove("hidden");
      return;
    }

    const payload = {
      name,
      amount: document.getElementById("fl-amount").value,
      proteinG: document.getElementById("fl-protein").value,
      carbsG: document.getElementById("fl-carbs").value,
      fatsG: document.getElementById("fl-fats").value,
      calories: document.getElementById("fl-kcal").value,
    };

    if (isEditing) {
      Storage.updateFoodInLibrary(existingItem.name, payload);
    } else {
      Storage.saveFoodToLibrary(payload);
    }

    closeSheet();
    render();
  });
}

function openMealTemplateEditorSheet(existingMeal = null) {
  const foodLibrary = Storage.getFoodLibrary();
  if (!foodLibrary.length) {
    openSheet(`
      <h2 style="margin: 0 0 6px;">Primero añade alimentos</h2>
      <p class="screen-subtitle" style="margin-bottom: 14px;">
        Para crear una comida compuesta necesitas tener al menos un alimento guardado en tu despensa.
      </p>
      <button type="button" id="meal-editor-add-food-btn" class="btn btn-primary full-width" style="margin-bottom:8px;">
        + Añadir mi primer alimento
      </button>
    `, { showCloseButton: false });
    document.getElementById("meal-editor-add-food-btn")?.addEventListener("click", () => {
      openFoodLibraryEditorSheet(null);
    });
    return;
  }

  const isEditing = Boolean(existingMeal);
  let draftName = existingMeal ? existingMeal.name : "";
  const qtyByName = new Map();
  if (existingMeal && Array.isArray(existingMeal.items)) {
    existingMeal.items.forEach((it) => {
      qtyByName.set(it.name.toLowerCase(), Math.max(0.5, Number(it.qty) || 1));
    });
  }

  const draw = () => {
    const selectedItems = foodLibrary
      .map((f) => {
        const qty = qtyByName.get(f.name.toLowerCase()) || 0;
        return qty > 0 ? { ...f, qty } : null;
      })
      .filter(Boolean);

    const totalP = round1(selectedItems.reduce((s, it) => s + (Number(it.proteinG) || 0) * it.qty, 0));
    const totalC = round1(selectedItems.reduce((s, it) => s + (Number(it.carbsG) || 0) * it.qty, 0));
    const totalG = round1(selectedItems.reduce((s, it) => s + (Number(it.fatsG) || 0) * it.qty, 0));
    const totalKcal = Math.round(selectedItems.reduce((s, it) => s + (Number(it.calories) || 0) * it.qty, 0));

    openSheet(`
      <form id="meal-template-form">
        <div class="editor-sheet-head">
          <div>
            <h2 style="margin: 0 0 2px;">${isEditing ? "Editar comida" : "Nueva comida"}</h2>
            <p class="screen-subtitle" style="margin: 0;">Combina alimentos para <strong>Hoy</strong>.</p>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">
            ${isEditing ? "Guardar" : "Guardar"}
          </button>
        </div>
        <p id="mt-error" class="error-msg hidden" style="margin:0 0 8px;"></p>

        <div class="field">
          <label for="mt-name">Nombre de la comida *</label>
          <input id="mt-name" type="text" value="${escapeHtml(draftName)}" placeholder="Ej: Desayuno habitual" required>
        </div>

        <div class="card" style="background:var(--surface-subtle);box-shadow:none;margin:10px 0 12px;padding:12px;">
          <div class="card-title-row" style="margin-bottom:6px;">
            <span style="font-size:0.84rem;font-weight:600;color:var(--muted);">Total (${selectedItems.length} alimento${selectedItems.length === 1 ? "" : "s"})</span>
            <span class="badge badge-warm">${totalKcal} kcal</span>
          </div>
          <div class="food-lib-macros">
            <div class="food-lib-pill macro-protein">Proteínas<strong>${formatMacroNum(totalP)} g</strong></div>
            <div class="food-lib-pill macro-carbs">Carbos<strong>${formatMacroNum(totalC)} g</strong></div>
            <div class="food-lib-pill macro-fats">Grasas<strong>${formatMacroNum(totalG)} g</strong></div>
          </div>
        </div>

        <h3 class="sheet-section-title" style="margin-top:0;">Alimentos incluidos</h3>
        <div class="meal-builder-list">
          ${foodLibrary
            .map((f, idx) => {
              const qty = qtyByName.get(f.name.toLowerCase()) || 0;
              const isSelected = qty > 0;
              return `
            <div class="meal-builder-row ${isSelected ? "selected" : ""}">
              <div class="meal-builder-info">
                <strong>${escapeHtml(f.name)}</strong>
                <span class="logged-food-meta">${f.amount ? `${escapeHtml(f.amount)} · ` : ""}${f.calories} kcal</span>
              </div>
              <div class="meal-builder-controls">
                ${
                  isSelected
                    ? `
                  <button type="button" class="btn btn-secondary btn-xs" data-mt-minus="${idx}" aria-label="Restar">−</button>
                  <span class="meal-builder-qty">${formatMacroNum(qty)}×</span>
                  <button type="button" class="btn btn-primary btn-xs" data-mt-plus="${idx}" aria-label="Sumar">+</button>
                `
                    : `<button type="button" class="btn btn-secondary btn-xs" data-mt-plus="${idx}">+ Añadir</button>`
                }
              </div>
            </div>`;
            })
            .join("")}
        </div>
      </form>
    `, { showCloseButton: false });

    const nameInput = document.getElementById("mt-name");
    nameInput.addEventListener("input", (e) => {
      draftName = e.target.value;
    });

    sheetContentEl.querySelectorAll("button[data-mt-plus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = foodLibrary[Number(btn.dataset.mtPlus)];
        const key = f.name.toLowerCase();
        const curr = qtyByName.get(key) || 0;
        qtyByName.set(key, curr === 0 ? 1 : Math.round((curr + 0.5) * 10) / 10);
        draw();
      });
    });

    sheetContentEl.querySelectorAll("button[data-mt-minus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = foodLibrary[Number(btn.dataset.mtMinus)];
        const key = f.name.toLowerCase();
        const curr = qtyByName.get(key) || 0;
        if (curr <= 0.5) {
          qtyByName.delete(key);
        } else {
          qtyByName.set(key, Math.round((curr - 0.5) * 10) / 10);
        }
        draw();
      });
    });

    document.getElementById("meal-template-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const name = document.getElementById("mt-name").value.trim();
      const err = document.getElementById("mt-error");
      if (!name) {
        err.textContent = "Introduce un nombre para la comida.";
        err.classList.remove("hidden");
        return;
      }
      if (!selectedItems.length) {
        err.textContent = "Selecciona al menos un alimento para la comida.";
        err.classList.remove("hidden");
        return;
      }

      if (isEditing) {
        Storage.updateMealInLibrary(existingMeal.id, { name, items: selectedItems });
      } else {
        Storage.saveMealToLibrary({ name, items: selectedItems });
      }
      closeSheet();
      render();
    });
  };

  draw();
}

function renderFoodsTab() {
  const allFoods = Storage.getFoodLibrary();
  const savedMeals = Storage.getMealLibrary();
  const query = state.foodSearchQuery.trim().toLowerCase();
  const filtered = query
    ? allFoods.filter((item) => item.name.toLowerCase().includes(query))
    : allFoods;
  const isExpanded = Boolean(state.foodsLibraryExpanded) || Boolean(query);
  const isMealsExpanded = Boolean(state.mealsLibraryExpanded);

  const compactMealsHtml = savedMeals.length
    ? savedMeals
        .map((m) => {
          const summary = m.items
            .map((it) => `${Number(it.qty) !== 1 ? `${formatMacroNum(it.qty)}× ` : ""}${it.name}`)
            .join(" · ");
          return `
        <div class="sport-compact-row">
          <div class="sport-compact-info">
            <strong>🍽️ ${escapeHtml(m.name)}</strong> <span class="badge badge-warm" style="padding:1px 6px;font-size:0.72rem;">${m.totalCalories} kcal</span>
            <span class="logged-food-meta">${escapeHtml(summary)}</span>
            <span class="logged-food-meta">Prot ${formatMacroNum(m.totalProteinG)}g · Carb ${formatMacroNum(m.totalCarbsG)}g · Gras ${formatMacroNum(m.totalFatsG)}g</span>
          </div>
          <div class="sport-compact-actions">
            <button type="button" class="btn btn-secondary btn-xs" data-edit-meal-id="${escapeHtml(m.id)}">Editar</button>
            <button type="button" class="btn btn-danger-ghost btn-xs" data-delete-meal-id="${escapeHtml(m.id)}" aria-label="Borrar ${escapeHtml(m.name)}">×</button>
          </div>
        </div>`;
        })
        .join("")
    : `
      <div style="text-align:center;padding:8px 4px;">
        <p class="screen-subtitle" style="margin:0 0 10px;">Combina varios de tus alimentos guardados (ej. <em>2× Pan + 2× Huevo</em>) para añadir comidas enteras en un toque.</p>
        <button type="button" id="empty-add-meal-btn" class="btn btn-primary btn-sm">+ Nueva comida</button>
      </div>
    `;

  const compactFoodsHtml = filtered.length
    ? filtered
        .map(
          (item) => `
      <div class="sport-compact-row">
        <div class="sport-compact-info">
          <strong>${escapeHtml(item.name)}</strong>${item.amount ? ` <span class="food-lib-amount">· ${escapeHtml(item.amount)}</span>` : ""}
          <span class="logged-food-meta">${item.calories} kcal · Prot ${formatMacroNum(item.proteinG)}g · Carb ${formatMacroNum(item.carbsG)}g · Gras ${formatMacroNum(item.fatsG)}g</span>
        </div>
        <div class="sport-compact-actions">
          <button type="button" class="btn btn-secondary btn-xs" data-edit-food-name="${escapeHtml(item.name)}">Editar</button>
          <button type="button" class="btn btn-danger-ghost btn-xs" data-delete-lib-food="${escapeHtml(item.name)}" aria-label="Borrar ${escapeHtml(item.name)}">×</button>
        </div>
      </div>`
        )
        .join("")
    : `<p class="screen-subtitle" style="margin:8px 0 0;">${allFoods.length ? "Sin coincidencias para esa búsqueda." : "Aún no has guardado alimentos."}</p>`;

  return `
    <div class="screen-header">
      <div>
        <h1>Alimentos</h1>
        <p class="screen-subtitle">${savedMeals.length} comida${savedMeals.length === 1 ? "" : "s"} · ${allFoods.length} alimento${allFoods.length === 1 ? "" : "s"}</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" id="add-lib-food-btn" class="btn btn-secondary btn-sm">+ Alimento</button>
        <button type="button" id="add-meal-template-btn" class="btn btn-primary btn-sm">+ Comida</button>
      </div>
    </div>

    <section class="card">
      <button type="button" id="toggle-meals-library-btn" class="collapsible-header" aria-expanded="${isMealsExpanded}">
        <div class="collapsible-title">
          <h3>Mis comidas guardadas</h3>
          <span class="badge ${savedMeals.length ? "" : "badge-muted"}">${savedMeals.length}</span>
        </div>
        <span class="collapsible-chevron" aria-hidden="true">${isMealsExpanded ? "▾" : "▸"}</span>
      </button>
      ${
        isMealsExpanded
          ? `<div class="sport-compact-list">${compactMealsHtml}</div>`
          : `<p class="screen-subtitle" style="margin:6px 0 0;">Pulsa para ver, editar o borrar tus comidas compuestas.</p>`
      }
    </section>

    <section class="card">
      <button type="button" id="toggle-foods-library-btn" class="collapsible-header" aria-expanded="${isExpanded}">
        <div class="collapsible-title">
          <h3>Mis alimentos guardados</h3>
          <span class="badge badge-muted">${allFoods.length}</span>
        </div>
        <span class="collapsible-chevron" aria-hidden="true">${isExpanded ? "▾" : "▸"}</span>
      </button>
      ${
        isExpanded
          ? `
        ${
          allFoods.length
            ? `<input id="foods-search-input" class="foods-search" type="search" style="margin:12px 0 8px;box-shadow:none;" value="${escapeHtml(state.foodSearchQuery)}" placeholder="Buscar alimento…">`
            : ""
        }
        <div class="sport-compact-list" style="margin-top:${allFoods.length ? "0" : "10px"};padding-top:${allFoods.length ? "0" : "10px"};border-top:${allFoods.length ? "none" : "1px solid var(--border)"};">
          ${compactFoodsHtml}
        </div>
      `
          : `<p class="screen-subtitle" style="margin:6px 0 0;">Pulsa para ver, buscar, editar o borrar tus alimentos.</p>`
      }
    </section>
  `;
}

function openSportEditorSheet(existingSport = null) {
  const isEditing = Boolean(existingSport);
  const sport = existingSport || {
    name: "",
    durationMinutes: 30,
    caloriesBurned: 250,
  };

  openSheet(`
    <h2 style="margin: 0 0 4px;">${isEditing ? "Editar deporte" : "Nuevo deporte"}</h2>
    <p class="screen-subtitle" style="margin-bottom: 12px;">Indica el tiempo de referencia y las kcal aproximadas quemadas.</p>
    <form id="sport-lib-form">
      <div class="field">
        <label for="sp-name">Deporte o actividad *</label>
        <input id="sp-name" type="text" value="${escapeHtml(sport.name)}" placeholder="Ej: Pádel, Natación, Correr" required>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="sp-duration">Tiempo (min) *</label>
          <input id="sp-duration" type="number" step="1" min="1" value="${escapeHtml(sport.durationMinutes)}" required>
        </div>
        <div class="field">
          <label for="sp-kcal">Kcal aprox *</label>
          <input id="sp-kcal" type="number" step="1" min="1" value="${escapeHtml(sport.caloriesBurned)}" required>
        </div>
      </div>
      <button type="submit" class="btn btn-primary full-width" style="margin-bottom:8px;">
        ${isEditing ? "Guardar cambios" : "Guardar deporte"}
      </button>
    </form>
  `);

  document.getElementById("sport-lib-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById("sp-name").value.trim(),
      durationMinutes: Number(document.getElementById("sp-duration").value),
      caloriesBurned: Number(document.getElementById("sp-kcal").value),
    };
    if (!payload.name) return;

    if (isEditing) {
      Storage.updateSportInLibrary(existingSport.name, payload);
    } else {
      Storage.saveSportToLibrary(payload);
    }
    closeSheet();
    render();
  });
}

function openSelectDaySportsSheet(plan, dateKey) {
  const library = Storage.getSportLibrary();
  const currentNames = new Set(
    (plan?.loggedWorkouts || []).map((w) => w.name.toLowerCase())
  );

  openSheet(`
    <h2 style="margin: 0 0 4px;">¿Qué deporte has hecho?</h2>
    <p class="screen-subtitle" style="margin-bottom: 12px;">
      Puedes marcar uno o varios. Tu dieta se recalculará con el total de kcal quemadas.
    </p>
    <form id="day-sports-form">
      <div class="sport-picker-list">
        ${library
          .map((s, idx) => {
            const checked = currentNames.has(s.name.toLowerCase());
            return `
          <label class="sport-picker-item">
            <input type="checkbox" data-sport-idx="${idx}" ${checked ? "checked" : ""}>
            <div>
              <strong>${escapeHtml(s.name)}</strong>
              <span class="logged-food-meta">${s.durationMinutes} min · ~${s.caloriesBurned} kcal</span>
            </div>
          </label>`;
          })
          .join("")}
      </div>
      <p id="day-sports-total" class="screen-subtitle" style="margin: 10px 0;"></p>
      <button type="submit" class="btn btn-primary full-width" style="margin-bottom: 8px;">
        Aplicar y recalcular dieta
      </button>
    </form>
  `);

  const form = document.getElementById("day-sports-form");
  const totalEl = document.getElementById("day-sports-total");
  const updateTotal = () => {
    const selected = Array.from(form.querySelectorAll("input[data-sport-idx]:checked")).map(
      (cb) => library[Number(cb.dataset.sportIdx)]
    );
    const total = selected.reduce((sum, s) => sum + (Number(s?.caloriesBurned) || 0), 0);
    totalEl.textContent = selected.length
      ? `${selected.length} deporte${selected.length === 1 ? "" : "s"} · +${total} kcal quemadas aprox`
      : "Sin seleccionar (se mantendrá +250 kcal por defecto si el día sigue activo)";
  };
  updateTotal();
  form.addEventListener("change", updateTotal);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const selected = Array.from(form.querySelectorAll("input[data-sport-idx]:checked")).map(
      (cb) => {
        const s = library[Number(cb.dataset.sportIdx)];
        return {
          id:
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `sp-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          name: s.name,
          durationMinutes: s.durationMinutes,
          caloriesBurned: s.caloriesBurned,
        };
      }
    );
    rebuildPlanForTrainingToggle(dateKey, true, selected);
    closeSheet();
    render();
  });
}

function renderSportsTab(plan, dateKey) {
  const library = Storage.getSportLibrary();
  const activeWorkouts = plan?.loggedWorkouts || [];
  const totalBurned = plan ? plan.getBurnedCalories() : 0;
  const targetDate = plan ? plan.date : parseDateKey(dateKey);
  const workout = getWorkoutForDate(targetDate);
  const isToday = dateKey === getDateKey(new Date());
  const isExpanded = Boolean(state.sportsLibraryExpanded);

  const activeListHtml = activeWorkouts.length
    ? activeWorkouts
        .map(
          (w) => `
      <div class="logged-food-item">
        <div>
          <strong>${escapeHtml(w.name)}</strong>
          <span class="logged-food-meta">${w.durationMinutes} min · ~${w.caloriesBurned} kcal quemadas</span>
        </div>
        <button type="button" class="logged-food-del" data-remove-day-sport="${escapeHtml(w.id)}" aria-label="Quitar deporte">×</button>
      </div>`
        )
        .join("")
    : `<p class="screen-subtitle" style="margin: 4px 0 10px;">Aún no has añadido deportes para ${isToday ? "hoy" : "este día"}.</p>`;

  const compactLibraryHtml = library
    .map(
      (s) => `
    <div class="sport-compact-row">
      <div class="sport-compact-info">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="logged-food-meta">${s.durationMinutes} min · ~${s.caloriesBurned} kcal</span>
      </div>
      <div class="sport-compact-actions">
        <button type="button" class="btn btn-primary btn-xs" data-quick-add-sport="${escapeHtml(s.name)}" aria-label="Añadir ${escapeHtml(s.name)}">+</button>
        <button type="button" class="btn btn-secondary btn-xs" data-edit-sport-name="${escapeHtml(s.name)}">Editar</button>
        <button type="button" class="btn btn-danger-ghost btn-xs" data-delete-sport-name="${escapeHtml(s.name)}" aria-label="Borrar ${escapeHtml(s.name)}">×</button>
      </div>
    </div>`
    )
    .join("");

  return `
    <div class="screen-header">
      <div>
        <h1>Deporte</h1>
        <p class="screen-subtitle">${formatDateNavLabel(dateKey)}</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <button type="button" id="add-lib-sport-btn" class="btn btn-primary btn-sm">+ Nuevo</button>
      </div>
    </div>

    <section class="card">
      <div class="card-title-row">
        <h2>Deportes del día</h2>
        <span class="badge ${totalBurned > 0 ? "" : "badge-muted"}">${totalBurned > 0 ? `+${totalBurned} kcal` : "0 kcal"}</span>
      </div>
      ${activeListHtml}
      <button type="button" id="sports-pick-day-btn" class="btn btn-secondary full-width">
        ${activeWorkouts.length ? "Elegir / editar deportes del día" : "Seleccionar deportes realizados"}
      </button>
    </section>

    <section class="card">
      <button type="button" id="toggle-sports-library-btn" class="collapsible-header" aria-expanded="${isExpanded}">
        <div class="collapsible-title">
          <h3>Mis deportes guardados</h3>
          <span class="badge badge-muted">${library.length}</span>
        </div>
        <span class="collapsible-chevron" aria-hidden="true">${isExpanded ? "▾" : "▸"}</span>
      </button>
      ${
        isExpanded
          ? `<div class="sport-compact-list">${compactLibraryHtml}</div>`
          : `<p class="screen-subtitle" style="margin:6px 0 0;">Pulsa para ver, añadir rápido, editar o borrar tus deportes.</p>`
      }
    </section>

    <section class="card sport-suggestion-card">
      <div class="card-title-row">
        <span class="badge ${plan?.workoutCompleted ? "" : "badge-warm"}">
          ${plan?.workoutCompleted ? "✓ Realizada hoy" : "💡 Sugerencia opcional"}
        </span>
        <span class="screen-subtitle" style="margin:0;">${workout.durationMinutes} min en casa</span>
      </div>
      <h3 style="margin: 6px 0 2px;">${escapeHtml(workout.title)}</h3>
      <p class="screen-subtitle" style="margin: 0 0 10px;">
        Es solo una idea sencilla por si hoy te apetece moverte para ayudar al déficit.
      </p>
      <details class="suggestion-details">
        <summary>Ver ejercicios (${workout.exercises.length})</summary>
        <ul class="exercise-list" style="margin-top:8px;">
          ${workout.exercises.map((ex) => `<li>${escapeHtml(ex)}</li>`).join("")}
        </ul>
      </details>
      ${
        plan
          ? `<button type="button" id="workout-toggle-btn" class="btn ${plan.workoutCompleted ? "btn-secondary" : "btn-warm-outline"} btn-sm full-width" style="margin-top:10px;">
              ${plan.workoutCompleted ? "Desmarcar sugerencia" : "La he hecho hoy"}
            </button>`
          : ""
      }
    </section>
  `;
}

function renderEvolutionTab() {
  const checkIns = Storage.getCheckIns();
  const latest = checkIns[checkIns.length - 1];
  const first = checkIns[0];
  const hasMultiple = checkIns.length >= 2;
  const msPerDay = 1000 * 60 * 60 * 24;
  const daysElapsed = Math.floor((Date.now() - latest.date.getTime()) / msPerDay);
  const daysRemaining = Math.max(0, 14 - daysElapsed);

  const buildStat = (label, key, unit) => {
    const cur = latest[key];
    const start = first[key];
    if (cur == null && start == null) return null;
    const value = cur != null ? `${formatMacroNum(cur)} ${unit}` : "—";
    let sub = "";
    if (hasMultiple && start != null) {
      if (cur != null) {
        const diff = round1(cur - start);
        const diffStr =
          diff === 0 ? "igual" : `${diff > 0 ? "+" : ""}${formatMacroNum(diff)} ${unit}`;
        sub = `Inicio: ${formatMacroNum(start)} (${diffStr})`;
      } else {
        sub = `Inicio: ${formatMacroNum(start)} ${unit}`;
      }
    }
    return { label, value, sub };
  };

  const latestStats = [
    buildStat("Peso", "weightKg", "kg"),
    buildStat("Cintura", "waistCm", "cm"),
    buildStat("% Grasa", "calculatedBodyFatPct", "%"),
    buildStat("Cuello", "neckCm", "cm"),
    buildStat("Cadera", "hipCm", "cm"),
    buildStat("Pecho", "chestCm", "cm"),
    buildStat("Cuádriceps", "quadsCm", "cm"),
    buildStat("Bíceps", "bicepsCm", "cm"),
  ].filter(Boolean);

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
          <div class="field">
            <label for="ci-chest">Pecho (cm)</label>
            <input id="ci-chest" type="number" step="0.1" value="${escapeHtml(latest.chestCm ?? "")}" placeholder="Opcional">
          </div>
          <div class="field">
            <label for="ci-quads">Cuádriceps (cm)</label>
            <input id="ci-quads" type="number" step="0.1" value="${escapeHtml(latest.quadsCm ?? "")}" placeholder="Opcional">
          </div>
          <div class="field">
            <label for="ci-biceps">Bíceps (cm)</label>
            <input id="ci-biceps" type="number" step="0.1" value="${escapeHtml(latest.bicepsCm ?? "")}" placeholder="Opcional">
          </div>
        </div>
        ${state.checkInError ? `<p class="error-msg">${escapeHtml(state.checkInError)}</p>` : ""}
        <button type="submit" class="btn btn-primary full-width">Guardar y recalibrar</button>
      </form>
    `
        : ""
    }

    <section class="card">
      <div class="card-title-row">
        <h3>Últimas medidas</h3>
        <span class="badge badge-muted">${hasMultiple ? `${formatDateShort(latest.date)}` : `Inicio · ${formatDateShort(first.date)}`}</span>
      </div>
      <div class="profile-stats-grid">
        ${latestStats
          .map(
            (st) => `
          <div class="profile-stat-card">
            <span class="profile-stat-label">${escapeHtml(st.label)}</span>
            <span class="profile-stat-value">${escapeHtml(st.value)}</span>
            ${st.sub ? `<span class="profile-stat-start">${escapeHtml(st.sub)}</span>` : ""}
          </div>`
          )
          .join("")}
      </div>
    </section>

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

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code class="chat-md-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^\*])\*([^\s*][^*]*?)\*(?!\*)/g, "$1<em>$2</em>");
}

function formatAssistantMessage(rawText) {
  const escaped = escapeHtml(rawText).replace(/\r\n/g, "\n");
  const lines = escaped.split("\n");
  const blocks = [];
  let listType = null; // "ul" | "ol" | null
  let listItems = [];
  let paraLines = [];

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(`<p class="chat-md-p">${paraLines.map(formatInlineMarkdown).join("<br>")}</p>`);
    paraLines = [];
  };

  const flushList = () => {
    if (!listItems.length || !listType) return;
    blocks.push(
      `<${listType} class="chat-md-list">${listItems.map((item) => `<li>${formatInlineMarkdown(item)}</li>`).join("")}</${listType}>`
    );
    listItems = [];
    listType = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }

    const headingMatch = line.match(/^#{1,4}\s+(.*)$/);
    if (headingMatch) {
      flushPara();
      flushList();
      blocks.push(`<h4 class="chat-md-h">${formatInlineMarkdown(headingMatch[1])}</h4>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.*)$/);
    if (ulMatch) {
      flushPara();
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      listItems.push(ulMatch[1]);
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (olMatch) {
      flushPara();
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      listItems.push(olMatch[1]);
      continue;
    }

    flushList();
    paraLines.push(line);
  }

  flushPara();
  flushList();
  return blocks.join("");
}

const VALID_MEAL_TYPES = new Set(Object.values(MealType));

function normalizeMealAction(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "").trim();
  const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
  if (!name || !itemsRaw.length) return null;

  const items = itemsRaw
    .map((it) => {
      const itName = String(it?.name || "").trim();
      if (!itName) return null;
      const qty = Math.max(0.1, Number(it.qty) || 1);
      const proteinG = round1(it.proteinG);
      const carbsG = round1(it.carbsG);
      const fatsG = round1(it.fatsG);
      const calories =
        Math.round(Number(it.calories)) ||
        Math.round(proteinG * 4 + carbsG * 4 + fatsG * 9);
      return {
        name: itName,
        amount: String(it.amount || "").trim(),
        qty,
        proteinG,
        carbsG,
        fatsG,
        calories,
      };
    })
    .filter(Boolean);

  if (!items.length) return null;

  const mealType = VALID_MEAL_TYPES.has(raw.mealType) ? raw.mealType : MealType.DINNER;
  const totalProteinG = round1(items.reduce((s, it) => s + it.proteinG * it.qty, 0));
  const totalCarbsG = round1(items.reduce((s, it) => s + it.carbsG * it.qty, 0));
  const totalFatsG = round1(items.reduce((s, it) => s + it.fatsG * it.qty, 0));
  const totalCalories = Math.round(items.reduce((s, it) => s + it.calories * it.qty, 0));

  return {
    name,
    mealType,
    items,
    totalCalories,
    totalProteinG,
    totalCarbsG,
    totalFatsG,
    savedInLibrary: false,
    addedToToday: false,
  };
}

function normalizeFoodAction(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name || "").trim();
  if (!name) return null;
  const proteinG = round1(raw.proteinG);
  const carbsG = round1(raw.carbsG);
  const fatsG = round1(raw.fatsG);
  const calories =
    Math.round(Number(raw.calories)) ||
    Math.round(proteinG * 4 + carbsG * 4 + fatsG * 9);
  return {
    name,
    amount: String(raw.amount || "").trim(),
    proteinG,
    carbsG,
    fatsG,
    calories,
    savedInLibrary: false,
  };
}

function safeParseLooseJson(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(cleaned);
}

function parseAssistantMealActions(rawText) {
  const text = String(rawText || "");
  const actions = [];
  const foodActions = [];
  const cleanText = text
    .replace(/```create_meal\s*([\s\S]*?)```/gi, (_, jsonStr) => {
      try {
        const parsed = safeParseLooseJson(jsonStr);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        list.forEach((item) => {
          const normalized = normalizeMealAction(item);
          if (normalized) actions.push(normalized);
        });
      } catch {
        // Ignore malformed JSON block gracefully
      }
      return "";
    })
    .replace(/```create_food\s*([\s\S]*?)```/gi, (_, jsonStr) => {
      try {
        const parsed = safeParseLooseJson(jsonStr);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.foods)
            ? parsed.foods
            : [parsed];
        list.forEach((item) => {
          const normalized = normalizeFoodAction(item);
          if (normalized) foodActions.push(normalized);
        });
      } catch {
        // Ignore malformed JSON block gracefully
      }
      return "";
    })
    .replace(/```json\s*([\s\S]*?)```/gi, (fullMatch, jsonStr) => {
      try {
        const parsed = safeParseLooseJson(jsonStr);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.foods)
            ? parsed.foods
            : [parsed];
        let matchedAny = false;
        list.forEach((item) => {
          if (item && Array.isArray(item.items)) {
            const normalized = normalizeMealAction(item);
            if (normalized) {
              actions.push(normalized);
              matchedAny = true;
            }
          } else if (
            item &&
            typeof item === "object" &&
            item.name &&
            (item.proteinG != null || item.calories != null)
          ) {
            const normalized = normalizeFoodAction(item);
            if (normalized) {
              foodActions.push(normalized);
              matchedAny = true;
            }
          }
        });
        return matchedAny ? "" : fullMatch;
      } catch {
        return fullMatch;
      }
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { cleanText, actions, foodActions };
}

function renderAssistantTab(profile) {
  const hasMessages = state.chatMessages.length > 0;
  const greetingName = profile.name ? `, ${escapeHtml(profile.name)}` : "";

  const welcomeHtml = `
    <div class="assistant-hero">
      <div class="assistant-avatar" aria-hidden="true">🌿</div>
      <h2>¡Hola${greetingName}!</h2>
      <p>Tengo acceso a toda tu app: tu plan de hoy, alimentos y comidas guardadas, deporte y evolución. Pídeme recomendaciones o que te cree nuevos alimentos y comidas.</p>
      <div class="assistant-chips">
        ${DEFAULT_CHAT_SUGGESTIONS.map(
          (q) =>
            `<button type="button" class="assistant-chip" data-chat-suggestion="${escapeHtml(q)}">${escapeHtml(q)}</button>`
        ).join("")}
      </div>
    </div>
  `;

  const bubbles = state.chatMessages
    .map((msg, msgIdx) => {
      if (msg.role === "assistant") {
        const actions = Array.isArray(msg.actions) ? msg.actions : [];
        const foodActions = Array.isArray(msg.foodActions) ? msg.foodActions : [];
        const actionsHtml = actions
          .map((meal, actIdx) => {
            const slotLabel = MEAL_LABELS[meal.mealType] || "Comida";
            const itemsHtml = (meal.items || [])
              .map(
                (it) =>
                  `<li><span>${escapeHtml(it.name)}${it.amount ? ` · ${escapeHtml(formatScaledAmount(it.amount, it.qty || 1))}` : it.qty && it.qty !== 1 ? ` ×${it.qty}` : ""}</span><span>${Math.round((it.calories || 0) * (it.qty || 1))} kcal</span></li>`
              )
              .join("");
            return `
              <div class="assistant-meal-card">
                <div class="assistant-meal-head">
                  <strong>${escapeHtml(meal.name)}</strong>
                  <span class="badge badge-warm">${escapeHtml(slotLabel)}</span>
                </div>
                <div class="assistant-meal-totals">${meal.totalCalories} kcal · Prot ${formatMacroNum(meal.totalProteinG)}g · Carb ${formatMacroNum(meal.totalCarbsG)}g · Gras ${formatMacroNum(meal.totalFatsG)}g</div>
                <ul class="assistant-meal-items">${itemsHtml}</ul>
                <div class="assistant-meal-actions">
                  <button type="button" class="btn ${meal.savedInLibrary ? "btn-soft" : "btn-primary"} btn-sm" data-save-ai-msg="${msgIdx}" data-save-ai-act="${actIdx}" ${meal.savedInLibrary ? "disabled" : ""}>
                    ${meal.savedInLibrary ? "✓ Guardada en Mis comidas" : "Guardar en Mis comidas"}
                  </button>
                  <button type="button" class="btn ${meal.addedToToday ? "btn-soft" : "btn-warm-outline"} btn-sm" data-add-ai-msg="${msgIdx}" data-add-ai-act="${actIdx}" ${meal.addedToToday ? "disabled" : ""}>
                    ${meal.addedToToday ? `✓ Añadida a ${escapeHtml(slotLabel)}` : `Añadir a ${escapeHtml(slotLabel)} (Hoy)`}
                  </button>
                </div>
              </div>
            `;
          })
          .join("");
        const foodActionsHtml = foodActions
          .map(
            (food, foodIdx) => `
              <div class="assistant-meal-card">
                <div class="assistant-meal-head">
                  <strong>${escapeHtml(food.name)}${food.amount ? ` · ${escapeHtml(food.amount)}` : ""}</strong>
                  <span class="badge">Alimento</span>
                </div>
                <div class="assistant-meal-totals">${food.calories} kcal · Prot ${formatMacroNum(food.proteinG)}g · Carb ${formatMacroNum(food.carbsG)}g · Gras ${formatMacroNum(food.fatsG)}g</div>
                <div class="assistant-meal-actions">
                  <button type="button" class="btn ${food.savedInLibrary ? "btn-soft" : "btn-primary"} btn-sm" data-save-ai-food-msg="${msgIdx}" data-save-ai-food-act="${foodIdx}" ${food.savedInLibrary ? "disabled" : ""}>
                    ${food.savedInLibrary ? "✓ Guardado en Mis alimentos" : "Guardar en Mis alimentos"}
                  </button>
                </div>
              </div>
            `
          )
          .join("");
        const textHtml = msg.text ? formatAssistantMessage(msg.text) : "";
        return `<div class="chat-bubble assistant">${textHtml}${actionsHtml}${foodActionsHtml}</div>`;
      }
      return `<div class="chat-bubble user">${escapeHtml(msg.text)}</div>`;
    })
    .join("");

  const typingBubble = state.chatSending
    ? `<div class="chat-bubble assistant typing">Pensando…</div>`
    : "";

  return `
    <div class="screen-header">
      <div>
        <h1>Asistente</h1>
        <p class="screen-subtitle">Tu apoyo nutricional diario</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${hasMessages ? `<button type="button" id="clear-chat-btn" class="btn-danger-ghost">Nueva charla</button>` : ""}
      </div>
    </div>

    <section class="card assistant-card">
      ${hasMessages ? `<div id="chat-messages" class="chat-messages">${bubbles}${typingBubble}</div>` : welcomeHtml}
      ${state.chatError ? `<p class="error-msg" style="margin-bottom:8px;">${escapeHtml(state.chatError)}</p>` : ""}
      <form id="chat-form" class="chat-form">
        <input id="chat-input" type="text" placeholder="¿Qué duda tienes hoy?" autocomplete="off" ${state.chatSending ? "disabled" : ""} required>
        <button type="submit" class="btn btn-primary" ${state.chatSending ? "disabled" : ""}>${state.chatSending ? "…" : "Enviar"}</button>
      </form>
    </section>
  `;
}

function openDietContextSheet(profile, latestCheckIn, plan) {
  const ageYears = profile.getAge();
  const bmr = Math.round(
    NutritionCalculator.calculateBMR({
      weightKg: latestCheckIn.weightKg,
      heightCm: profile.heightCm,
      ageYears,
      sex: profile.sex,
    })
  );
  const factor = NutritionCalculator.getActivityFactor(profile.activityLevel);
  const tdee = NutritionCalculator.calculateTDEE({
    weightKg: latestCheckIn.weightKg,
    heightCm: profile.heightCm,
    ageYears,
    sex: profile.sex,
    activityLevel: profile.activityLevel,
  });
  const formulaBase = NutritionCalculator.calculateTargetCalories({
    weightKg: latestCheckIn.weightKg,
    heightCm: profile.heightCm,
    ageYears,
    sex: profile.sex,
    activityLevel: profile.activityLevel,
    goal: profile.goal,
    isTrainingDay: false,
  });
  const currentBase = Storage.getCustomBaseCalories() ?? formulaBase;
  const biweeklyDiff = currentBase - formulaBase;
  const burnedKcal = plan?.getBurnedCalories() || 0;
  const extraKcal = plan?.isTrainingDay ? Math.max(0, plan.targetCalories - currentBase) : 0;

  const goalDescription =
    profile.goal === Goal.LOSE_WEIGHT
      ? "Déficit calórico (~20% por debajo de tu gasto diario) con suelo de seguridad para perder grasa sin pasar hambre."
      : profile.goal === Goal.GAIN_MUSCLE
        ? "Superávit ligero (~12% por encima de tu gasto diario) para facilitar la ganancia muscular minimizando grasa."
        : "Equilibrio calórico (100% de tu gasto diario) para mantener tu peso y composición corporal.";

  openSheet(`
    <h2 style="margin: 0 0 4px;">Contexto de tu dieta</h2>
    <p class="screen-subtitle" style="margin-bottom: 12px;">Cómo calculamos tus calorías, macros y reparto diario.</p>

    <div class="ctx-block">
      <div class="card-title-row" style="margin-bottom:4px;">
        <strong>Objetivo: ${GOAL_LABELS[profile.goal]}</strong>
        <span class="badge">${ACTIVITY_LABELS[profile.activityLevel]}</span>
      </div>
      <p class="screen-subtitle" style="margin:0;">${goalDescription}</p>
    </div>

    <div class="ctx-block">
      <h3 class="sheet-section-title" style="margin-top:0;">De dónde salen tus kcal</h3>
      <div class="ctx-row">
        <span>Metabolismo basal (TMB, Mifflin-St Jeor)</span>
        <strong>${bmr} kcal</strong>
      </div>
      <div class="ctx-row">
        <span>Gasto diario base (×${String(factor).replace(".", ",")})</span>
        <strong>${tdee} kcal</strong>
      </div>
      <div class="ctx-row">
        <span>Objetivo base (día de descanso)</span>
        <strong>${formulaBase} kcal</strong>
      </div>
      ${
        biweeklyDiff !== 0
          ? `<div class="ctx-row">
              <span>Ajuste por check-ins bisemanales</span>
              <strong>${biweeklyDiff > 0 ? `+${biweeklyDiff}` : biweeklyDiff} kcal</strong>
            </div>`
          : ""
      }
      ${
        plan?.isTrainingDay
          ? `<div class="ctx-row">
              <span>Extra por deporte${burnedKcal > 0 ? ` (${plan.loggedWorkouts.length} reg.)` : " (por defecto)"}</span>
              <strong>+${extraKcal} kcal</strong>
            </div>`
          : ""
      }
      <div class="ctx-row ctx-total">
        <span>Objetivo total ${plan ? "de este día" : "base"}</span>
        <strong>${plan ? plan.targetCalories : currentBase} kcal</strong>
      </div>
    </div>

    <div class="ctx-block">
      <h3 class="sheet-section-title" style="margin-top:0;">Explicación de tus cantidades</h3>
      <div class="ctx-row">
        <span><strong>Proteínas</strong> (1,9 g/kg × ${latestCheckIn.weightKg} kg · 4 kcal/g)</span>
        <strong>${plan ? plan.targetProteinG : Math.round(latestCheckIn.weightKg * 1.9)} g</strong>
      </div>
      <div class="ctx-row">
        <span><strong>Grasas</strong> (25% de kcal base · 9 kcal/g)</span>
        <strong>${plan ? plan.targetFatsG : Math.round((currentBase * 0.25) / 9)} g</strong>
      </div>
      <div class="ctx-row">
        <span><strong>Carbos</strong> (resto de kcal + extra deporte · 4 kcal/g)</span>
        <strong>${plan ? plan.targetCarbsG : Math.round(Math.max(0, currentBase - Math.round(latestCheckIn.weightKg * 1.9) * 4 - Math.round((currentBase * 0.25) / 9) * 9) / 4)} g</strong>
      </div>
    </div>

    <div class="ctx-block">
      <h3 class="sheet-section-title" style="margin-top:0;">Reparto en 5 comidas</h3>
      <p class="screen-subtitle" style="margin:0;">
        Desayuno <strong>20%</strong> · Almuerzo <strong>10%</strong> · Comida <strong>35%</strong> · Merienda <strong>10%</strong> · Cena <strong>25%</strong>.
        Las comidas principales (Comida y Cena) priorizan un mínimo de <strong>30 g de proteína</strong>.
      </p>
      <p class="screen-subtitle" style="margin:6px 0 0;">
        <strong>Verdura y fruta diaria:</strong> incluye ~<strong>400 g de verdura</strong> (Comida y Cena) y <strong>2–3 piezas de fruta</strong> (Desayuno, Almuerzo y Merienda).
      </p>
    </div>

    <p class="disclaimer" style="margin-top:8px;">
      Cada <strong>14 días</strong> evaluamos tu peso y cintura en <em>Evolución</em> para ajustar tus calorías (±100 kcal si te estancas). Valores orientativos: no sustituyen a un profesional sanitario.
    </p>
  `, { showCloseButton: false });
}

function attachMainListeners(profile, latestCheckIn, plan) {
  document.getElementById("open-settings-btn")?.addEventListener("click", openSettingsSheet);
  document.getElementById("open-diet-context-btn")?.addEventListener("click", () => {
    openDietContextSheet(profile, latestCheckIn, plan);
  });

  if (state.tab === "today") {
    document.getElementById("open-profile-btn")?.addEventListener("click", () => {
      openProfileSheet(profile, latestCheckIn, Storage.getCheckIns(), plan);
    });

    document.getElementById("date-prev-btn")?.addEventListener("click", () => {
      state.selectedDateKey = shiftDateKey(state.selectedDateKey, -1);
      render();
    });

    document.getElementById("date-next-btn")?.addEventListener("click", () => {
      const todayKey = getDateKey(new Date());
      if (state.selectedDateKey < todayKey) {
        state.selectedDateKey = shiftDateKey(state.selectedDateKey, 1);
        render();
      }
    });

    document.getElementById("create-past-day-btn")?.addEventListener("click", () => {
      createPlanForDateKey(state.selectedDateKey);
      render();
    });

    if (!plan) return;

    const toggle = document.getElementById("training-toggle");
    toggle.addEventListener("change", () => {
      if (toggle.checked) {
        rebuildPlanForTrainingToggle(state.selectedDateKey, true);
        render();
        const updatedPlan = getPlanForDateKey(state.selectedDateKey);
        if (updatedPlan) openSelectDaySportsSheet(updatedPlan, state.selectedDateKey);
      } else {
        rebuildPlanForTrainingToggle(state.selectedDateKey, false, []);
        render();
      }
    });

    document.getElementById("pick-day-sports-btn")?.addEventListener("click", () => {
      openSelectDaySportsSheet(plan, state.selectedDateKey);
    });

    document.getElementById("water-minus-btn")?.addEventListener("click", () => {
      plan.waterGlasses = Math.max(0, plan.waterGlasses - 1);
      Storage.saveDailyPlan(plan);
      render();
    });

    document.getElementById("water-plus-btn")?.addEventListener("click", () => {
      plan.waterGlasses = plan.waterGlasses + 1;
      Storage.saveDailyPlan(plan);
      render();
    });

    document.querySelectorAll("button[data-water-glass]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.waterGlass);
        plan.waterGlasses = plan.waterGlasses === num ? num - 1 : num;
        Storage.saveDailyPlan(plan);
        render();
      });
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

    document.querySelectorAll("button[data-log-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const meal = plan.meals.find((m) => m.id === btn.dataset.logMealId);
        if (meal) openLogFoodSheet(meal, plan);
      });
    });

    document.querySelectorAll("button[data-toggle-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mealId = btn.dataset.toggleMealId;
        if (!mealId) return;
        state.expandedMeals[mealId] = !state.expandedMeals[mealId];
        render();
      });
    });

    document.querySelectorAll("button[data-del-food-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const meal = plan.meals.find((m) => m.id === btn.dataset.delMealId);
        if (meal) {
          meal.loggedFoods = meal.loggedFoods.filter(
            (f) => f.id !== btn.dataset.delFoodId
          );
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
  } else if (state.tab === "sports") {
    document.getElementById("toggle-sports-library-btn")?.addEventListener("click", () => {
      state.sportsLibraryExpanded = !state.sportsLibraryExpanded;
      render();
    });

    document.getElementById("add-lib-sport-btn")?.addEventListener("click", () => {
      openSportEditorSheet(null);
    });

    document.getElementById("sports-pick-day-btn")?.addEventListener("click", () => {
      const targetPlan = plan || createPlanForDateKey(state.selectedDateKey);
      if (targetPlan) openSelectDaySportsSheet(targetPlan, state.selectedDateKey);
    });

    document.getElementById("workout-toggle-btn")?.addEventListener("click", () => {
      if (!plan) return;
      plan.workoutCompleted = !plan.workoutCompleted;
      Storage.saveDailyPlan(plan);
      render();
    });

    document.querySelectorAll("button[data-remove-day-sport]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!plan) return;
        const next = plan.loggedWorkouts.filter((w) => w.id !== btn.dataset.removeDaySport);
        rebuildPlanForTrainingToggle(state.selectedDateKey, next.length > 0, next);
        render();
      });
    });

    document.querySelectorAll("button[data-quick-add-sport]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sport = Storage.getSportLibrary().find(
          (s) => s.name.toLowerCase() === btn.dataset.quickAddSport.toLowerCase()
        );
        if (!sport) return;
        const targetPlan = plan || createPlanForDateKey(state.selectedDateKey);
        if (!targetPlan) return;
        const next = [
          ...targetPlan.loggedWorkouts,
          {
            id:
              typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `sp-${Date.now()}-${Math.random().toString(16).slice(2)}`,
            name: sport.name,
            durationMinutes: sport.durationMinutes,
            caloriesBurned: sport.caloriesBurned,
          },
        ];
        rebuildPlanForTrainingToggle(state.selectedDateKey, true, next);
        render();
      });
    });

    document.querySelectorAll("button[data-edit-sport-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sport = Storage.getSportLibrary().find(
          (s) => s.name.toLowerCase() === btn.dataset.editSportName.toLowerCase()
        );
        if (sport) openSportEditorSheet(sport);
      });
    });

    document.querySelectorAll("button[data-delete-sport-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        Storage.deleteSportFromLibrary(btn.dataset.deleteSportName);
        render();
      });
    });
  } else if (state.tab === "foods") {
    document.getElementById("toggle-meals-library-btn")?.addEventListener("click", () => {
      state.mealsLibraryExpanded = !state.mealsLibraryExpanded;
      render();
    });

    document.getElementById("toggle-foods-library-btn")?.addEventListener("click", () => {
      state.foodsLibraryExpanded = !state.foodsLibraryExpanded;
      render();
    });

    document.getElementById("add-meal-template-btn")?.addEventListener("click", () => {
      openMealTemplateEditorSheet(null);
    });
    document.getElementById("empty-add-meal-btn")?.addEventListener("click", () => {
      openMealTemplateEditorSheet(null);
    });

    document.querySelectorAll("button[data-edit-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const meal = Storage.getMealLibrary().find((m) => m.id === btn.dataset.editMealId);
        if (meal) openMealTemplateEditorSheet(meal);
      });
    });

    document.querySelectorAll("button[data-delete-meal-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        Storage.deleteMealFromLibrary(btn.dataset.deleteMealId);
        render();
      });
    });

    document.getElementById("add-lib-food-btn")?.addEventListener("click", () => {
      openFoodLibraryEditorSheet(null);
    });
    document.getElementById("empty-add-food-btn")?.addEventListener("click", () => {
      openFoodLibraryEditorSheet(null);
    });

    const searchInput = document.getElementById("foods-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        const cursorPos = e.target.selectionStart;
        state.foodSearchQuery = e.target.value;
        render();
        const nextInput = document.getElementById("foods-search-input");
        if (nextInput) {
          nextInput.focus();
          if (typeof cursorPos === "number") {
            nextInput.setSelectionRange(cursorPos, cursorPos);
          }
        }
      });
    }

    document.querySelectorAll("button[data-edit-food-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.editFoodName;
        const item = Storage.getFoodLibrary().find(
          (f) => f.name.toLowerCase() === name.toLowerCase()
        );
        if (item) openFoodLibraryEditorSheet(item);
      });
    });

    document.querySelectorAll("button[data-delete-lib-food]").forEach((btn) => {
      btn.addEventListener("click", () => {
        Storage.deleteFoodFromLibrary(btn.dataset.deleteLibFood);
        render();
      });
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
      Storage.clearDietData();
      state.confirmingReset = false;
      state.view = "welcome";
      state.onboardingStep = 1;
      state.showCheckInForm = false;
      state.chatMessages = [];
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
        const chestCm = parseOptionalNumber(document.getElementById("ci-chest").value);
        const quadsCm = parseOptionalNumber(document.getElementById("ci-quads").value);
        const bicepsCm = parseOptionalNumber(document.getElementById("ci-biceps").value);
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
          chestCm,
          quadsCm,
          bicepsCm,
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
    if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;

    document.getElementById("clear-chat-btn")?.addEventListener("click", () => {
      state.chatMessages = [];
      state.chatError = "";
      Storage.saveChatHistory([]);
      render();
    });

    const submitQuestion = async (rawText) => {
      const text = String(rawText || "").trim();
      if (!text || state.chatSending) return;

      state.chatError = "";
      state.chatMessages.push({ role: "user", text });
      Storage.saveChatHistory(state.chatMessages);

      const settings = Storage.getSettings();
      if (!GeminiService.isConfigured(settings)) {
        state.chatMessages.push({
          role: "assistant",
          text: "El asistente no está activado todavía. Puedes activarlo desde Ajustes (⚙️).",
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
          checkIns: Storage.getCheckIns(),
          recentPlans: Storage.getRecentDailyPlans(7),
          foodLibrary: Storage.getFoodLibrary(),
          mealLibrary: Storage.getMealLibrary(),
          sportLibrary: Storage.getSportLibrary(),
          customBaseCalories: Storage.getCustomBaseCalories(),
          settings,
        });
        const rawText = typeof reply === "string" ? reply : reply?.text || "";
        const { cleanText, actions: parsedMeals, foodActions: parsedFoods } =
          parseAssistantMealActions(rawText);

        const toolMeals = Array.isArray(reply?.toolMeals)
          ? reply.toolMeals.map(normalizeMealAction).filter(Boolean)
          : [];
        const toolFoods = Array.isArray(reply?.toolFoods)
          ? reply.toolFoods.map(normalizeFoodAction).filter(Boolean)
          : [];

        const actions = [...toolMeals, ...parsedMeals];
        const foodActions = [...toolFoods, ...parsedFoods];

        state.chatMessages.push({
          role: "assistant",
          text:
            cleanText ||
            (actions.length || foodActions.length ? "He preparado esto para ti:" : ""),
          actions: actions.length ? actions : undefined,
          foodActions: foodActions.length ? foodActions : undefined,
        });
        Storage.saveChatHistory(state.chatMessages);
      } catch (err) {
        state.chatError = err.message;
      } finally {
        state.chatSending = false;
        render();
      }
    };

    document.querySelectorAll("button[data-save-ai-food-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msgIdx = Number(btn.dataset.saveAiFoodMsg);
        const foodIdx = Number(btn.dataset.saveAiFoodAct);
        const foodAction = state.chatMessages[msgIdx]?.foodActions?.[foodIdx];
        if (!foodAction || foodAction.savedInLibrary) return;
        Storage.saveFoodToLibrary({
          name: foodAction.name,
          amount: foodAction.amount,
          proteinG: foodAction.proteinG,
          carbsG: foodAction.carbsG,
          fatsG: foodAction.fatsG,
          calories: foodAction.calories,
        });
        foodAction.savedInLibrary = true;
        Storage.saveChatHistory(state.chatMessages);
        render();
      });
    });

    document.querySelectorAll("button[data-save-ai-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msgIdx = Number(btn.dataset.saveAiMsg);
        const actIdx = Number(btn.dataset.saveAiAct);
        const mealAction = state.chatMessages[msgIdx]?.actions?.[actIdx];
        if (!mealAction || mealAction.savedInLibrary) return;
        Storage.saveMealToLibrary({
          name: mealAction.name,
          items: mealAction.items,
        });
        mealAction.savedInLibrary = true;
        Storage.saveChatHistory(state.chatMessages);
        render();
      });
    });

    document.querySelectorAll("button[data-add-ai-msg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const msgIdx = Number(btn.dataset.addAiMsg);
        const actIdx = Number(btn.dataset.addAiAct);
        const mealAction = state.chatMessages[msgIdx]?.actions?.[actIdx];
        if (!mealAction || mealAction.addedToToday) return;
        const targetMeal =
          plan.meals.find((m) => m.type === mealAction.mealType) ||
          plan.meals.find((m) => m.type === MealType.DINNER) ||
          plan.meals[0];
        if (!targetMeal) return;
        (mealAction.items || []).forEach((it) => {
          const multiplier = Math.max(0.1, Number(it.qty) || 1);
          const id =
            typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `food-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          targetMeal.loggedFoods.push({
            id,
            name: it.name,
            amount: formatScaledAmount(it.amount, multiplier),
            proteinG: round1((Number(it.proteinG) || 0) * multiplier),
            carbsG: round1((Number(it.carbsG) || 0) * multiplier),
            fatsG: round1((Number(it.fatsG) || 0) * multiplier),
            calories: Math.round((Number(it.calories) || 0) * multiplier),
          });
        });
        Storage.saveDailyPlan(plan);
        mealAction.addedToToday = true;
        Storage.saveChatHistory(state.chatMessages);
        render();
      });
    });

    document.querySelectorAll("button[data-chat-suggestion]").forEach((btn) => {
      btn.addEventListener("click", () => {
        submitQuestion(btn.dataset.chatSuggestion);
      });
    });

    chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      submitQuestion(chatInput.value);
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

  const selectedPlan = getPlanForDateKey(state.selectedDateKey);
  const todayPlan = getPlanForDateKey(getDateKey(new Date()));
  appHeaderEl.classList.remove("hidden");
  tabBarEl.classList.remove("hidden");
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.tab);
  });

  if (state.tab === "today") {
    appEl.innerHTML = renderTodayTab(profile, selectedPlan, state.selectedDateKey);
  } else if (state.tab === "foods") {
    appEl.innerHTML = renderFoodsTab();
  } else if (state.tab === "sports") {
    appEl.innerHTML = renderSportsTab(selectedPlan, state.selectedDateKey);
  } else if (state.tab === "evolution") {
    appEl.innerHTML = renderEvolutionTab();
  } else {
    appEl.innerHTML = renderAssistantTab(profile, latestCheckIn, todayPlan);
  }

  attachMainListeners(
    profile,
    latestCheckIn,
    state.tab === "today" ? selectedPlan : todayPlan
  );
}

// Register Service Worker for offline PWA support
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update())
      .catch(() => {});
  });
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tab = btn.dataset.tab;
    render();
  });
});

headerSettingsBtnEl?.addEventListener("click", openSettingsSheet);
sheetCloseEl.addEventListener("click", closeSheet);
sheetBackdropEl.addEventListener("click", (e) => {
  if (e.target === sheetBackdropEl) closeSheet();
});

// Smooth swipe/drag down to dismiss bottom sheet
(() => {
  let dragging = false;
  let startY = 0;
  let currentDeltaY = 0;
  let startTime = 0;

  const startDrag = (clientY) => {
    if (sheetModalEl.scrollTop > 0) return;
    dragging = true;
    startY = clientY;
    currentDeltaY = 0;
    startTime = Date.now();
    sheetModalEl.style.transition = "none";
  };

  const moveDrag = (clientY, event) => {
    if (!dragging) return;
    const delta = clientY - startY;
    if (delta <= 0) {
      currentDeltaY = 0;
      sheetModalEl.style.transform = "translateY(0)";
      sheetBackdropEl.style.backgroundColor = "";
      return;
    }
    if (event && event.cancelable) event.preventDefault();
    currentDeltaY = delta;
    sheetModalEl.style.transform = `translateY(${delta}px)`;
    const alpha = Math.max(0.08, 0.45 * (1 - delta / 360));
    sheetBackdropEl.style.backgroundColor = `rgba(16, 24, 40, ${alpha.toFixed(3)})`;
  };

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    const elapsed = Math.max(1, Date.now() - startTime);
    const velocity = currentDeltaY / elapsed; // px/ms

    if (currentDeltaY > 95 || (currentDeltaY > 40 && velocity > 0.45)) {
      sheetModalEl.style.transition = "transform 0.2s ease-out";
      sheetModalEl.style.transform = "translateY(100%)";
      sheetBackdropEl.style.transition = "background-color 0.2s ease-out";
      sheetBackdropEl.style.backgroundColor = "rgba(16, 24, 40, 0)";
      setTimeout(() => {
        sheetBackdropEl.style.transition = "";
        closeSheet();
      }, 200);
    } else {
      sheetModalEl.style.transition = "transform 0.2s ease-out";
      sheetModalEl.style.transform = "translateY(0)";
      sheetBackdropEl.style.backgroundColor = "";
    }
    currentDeltaY = 0;
  };

  sheetModalEl.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) startDrag(e.touches[0].clientY);
  }, { passive: true });
  sheetModalEl.addEventListener("touchmove", (e) => {
    if (e.touches.length === 1) moveDrag(e.touches[0].clientY, e);
  }, { passive: false });
  sheetModalEl.addEventListener("touchend", endDrag, { passive: true });
  sheetModalEl.addEventListener("touchcancel", endDrag, { passive: true });

  const handleEl = sheetModalEl.querySelector(".sheet-handle");
  if (handleEl) {
    handleEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return;
      startDrag(e.clientY);
      const onMove = (ev) => moveDrag(ev.clientY, ev);
      const onUp = () => {
        endDrag();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }
})();

// Initialize Firebase Auth & real-time Firestore sync (no-op if offline/unconfigured)
function initCloudSync() {
  const settings = Storage.getSettings();
  if (!FirebaseService.isConfigured(settings)) return;

  FirebaseService.handleRedirectResult(settings).catch((err) => {
    console.warn("Firebase redirect result error:", err);
  });

  FirebaseService.onAuthChange(settings, async (user) => {
    state.cloudUser = user || null;
    if (!user) {
      FirebaseService.unsubscribe();
      state.cloudSyncStatus = "local";
      render();
      return;
    }

    try {
      state.cloudSyncStatus = "syncing";
      const remote = await FirebaseService.loadState(settings, user.uid);
      const local = Storage.exportSnapshot();

      if (remote && remote.profile) {
        Storage.importSnapshot(remote);
        const savedChat = Storage.getChatHistory();
        if (savedChat.length) state.chatMessages = savedChat;
      } else if (local.profile || local.foodLibrary.length) {
        await FirebaseService.saveState(settings, user.uid, local);
      }

      state.cloudSyncStatus = "synced";
      render();

      FirebaseService.subscribeState(settings, user.uid, (remoteData) => {
        if (!remoteData) return;
        Storage.importSnapshot(remoteData);
        const savedChat = Storage.getChatHistory();
        if (savedChat.length) state.chatMessages = savedChat;
        state.cloudSyncStatus = "synced";
        render();
      });
    } catch (err) {
      console.warn("Firebase initial sync error:", err);
      state.cloudSyncStatus = "error";
    }
  }).catch((err) => {
    console.warn("Firebase auth init error:", err);
  });
}

// Wrap Storage write methods so any local data change auto-syncs to Firestore when signed in
[
  "saveProfile",
  "addCheckIn",
  "saveDailyPlan",
  "saveFoodToLibrary",
  "updateFoodInLibrary",
  "deleteFoodFromLibrary",
  "saveMealToLibrary",
  "updateMealInLibrary",
  "deleteMealFromLibrary",
  "saveSportToLibrary",
  "updateSportInLibrary",
  "deleteSportFromLibrary",
  "saveCustomBaseCalories",
  "saveChatHistory",
].forEach((methodName) => {
  const orig = Storage[methodName].bind(Storage);
  Storage[methodName] = (...args) => {
    const res = orig(...args);
    scheduleCloudSync();
    return res;
  };
});

render();
initCloudSync();
