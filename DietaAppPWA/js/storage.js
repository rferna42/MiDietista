import { BodyCheckIn, DailyPlan, UserProfile } from "./models.js";

const KEYS = Object.freeze({
  PROFILE: "midietista_profile_v1",
  CHECK_INS: "midietista_checkins_v1",
  DAILY_PLANS: "midietista_daily_plans_v1",
  CUSTOM_BASE_CALORIES: "midietista_base_calories_v1",
  SETTINGS: "midietista_settings_v1",
  CHAT_HISTORY: "midietista_chat_history_v1",
  FOOD_LIBRARY: "midietista_food_library_v1",
  MEAL_LIBRARY: "midietista_meal_library_v1",
  SPORT_LIBRARY: "midietista_sport_library_v1",
});

const DEFAULT_SPORTS = [
  { name: "Caminar rápido", durationMinutes: 30, caloriesBurned: 150 },
  { name: "Correr", durationMinutes: 30, caloriesBurned: 300 },
  { name: "Bicicleta", durationMinutes: 30, caloriesBurned: 240 },
  { name: "Fuerza / Gimnasio", durationMinutes: 45, caloriesBurned: 250 },
];

function readJSON(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function getDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseDateKey(dateKey) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1, 12, 0, 0);
}

export const Storage = {
  getProfile() {
    const data = readJSON(KEYS.PROFILE);
    return data ? new UserProfile(data) : null;
  },

  saveProfile(profile) {
    writeJSON(KEYS.PROFILE, profile.toJSON());
  },

  getCheckIns() {
    const list = readJSON(KEYS.CHECK_INS, []);
    return list
      .map((item) => new BodyCheckIn(item))
      .sort((a, b) => a.date.getTime() - b.date.getTime());
  },

  getLatestCheckIn() {
    const list = this.getCheckIns();
    return list.length ? list[list.length - 1] : null;
  },

  addCheckIn(checkIn) {
    const list = this.getCheckIns();
    list.push(checkIn);
    writeJSON(
      KEYS.CHECK_INS,
      list.map((c) => c.toJSON())
    );
  },

  getDailyPlan(date = new Date()) {
    return this.getDailyPlanByKey(getDateKey(date));
  },

  getDailyPlanByKey(dateKey) {
    const all = readJSON(KEYS.DAILY_PLANS, {});
    const data = all[dateKey];
    return data ? new DailyPlan(data) : null;
  },

  saveDailyPlan(plan) {
    const all = readJSON(KEYS.DAILY_PLANS, {});
    all[getDateKey(plan.date)] = plan.toJSON();
    writeJSON(KEYS.DAILY_PLANS, all);
  },

  getRecentDailyPlans(limit = 7) {
    const all = readJSON(KEYS.DAILY_PLANS, {});
    const todayKey = getDateKey(new Date());
    return Object.keys(all)
      .filter((key) => key <= todayKey)
      .sort()
      .slice(-limit)
      .map((key) => ({ dateKey: key, plan: new DailyPlan(all[key]) }));
  },

  getFoodLibrary() {
    return readJSON(KEYS.FOOD_LIBRARY, []);
  },

  saveFoodToLibrary(food) {
    const name = String(food.name || "").trim();
    if (!name) return;
    const proteinG = Math.round((Number(food.proteinG) || 0) * 10) / 10;
    const carbsG = Math.round((Number(food.carbsG) || 0) * 10) / 10;
    const fatsG = Math.round((Number(food.fatsG) || 0) * 10) / 10;
    const calories =
      Math.round(Number(food.calories)) ||
      Math.round(proteinG * 4 + carbsG * 4 + fatsG * 9);
    const list = this.getFoodLibrary().filter(
      (item) => item.name.toLowerCase() !== name.toLowerCase()
    );
    list.unshift({
      name,
      amount: String(food.amount || "").trim(),
      proteinG,
      carbsG,
      fatsG,
      calories,
    });
    writeJSON(KEYS.FOOD_LIBRARY, list.slice(0, 150));
  },

  updateFoodInLibrary(originalName, food) {
    const prevKey = String(originalName || "").trim().toLowerCase();
    const list = this.getFoodLibrary().filter(
      (item) => item.name.toLowerCase() !== prevKey
    );
    writeJSON(KEYS.FOOD_LIBRARY, list);
    this.saveFoodToLibrary(food);
  },

  deleteFoodFromLibrary(name) {
    const key = String(name || "").trim().toLowerCase();
    const list = this.getFoodLibrary().filter(
      (item) => item.name.toLowerCase() !== key
    );
    writeJSON(KEYS.FOOD_LIBRARY, list);
  },

  getCustomBaseCalories() {
    const val = readJSON(KEYS.CUSTOM_BASE_CALORIES, null);
    return typeof val === "number" ? val : null;
  },

  saveCustomBaseCalories(calories) {
    writeJSON(KEYS.CUSTOM_BASE_CALORIES, Math.round(Number(calories)));
  },

  getSettings() {
    const saved = readJSON(KEYS.SETTINGS, {});
    const legacyModels = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite"]);
    const model =
      saved.geminiModel && !legacyModels.has(saved.geminiModel)
        ? saved.geminiModel
        : "gemini-3.5-flash-lite";
    return {
      geminiApiKey: saved.geminiApiKey || "",
      geminiProxyUrl: saved.geminiProxyUrl || "",
      geminiModel: model,
      firebaseConfigJSON: saved.firebaseConfigJSON || "",
    };
  },

  saveSettings(settings) {
    writeJSON(KEYS.SETTINGS, settings);
  },

  getChatHistory() {
    return readJSON(KEYS.CHAT_HISTORY, []);
  },

  saveChatHistory(messages) {
    writeJSON(KEYS.CHAT_HISTORY, messages.slice(-40));
  },

  getSportLibrary() {
    const saved = readJSON(KEYS.SPORT_LIBRARY, null);
    if (Array.isArray(saved) && saved.length > 0) return saved;
    return DEFAULT_SPORTS.map((s) => ({ ...s }));
  },

  saveSportToLibrary(sport) {
    const name = String(sport.name || "").trim();
    if (!name) return;
    const durationMinutes = Math.max(1, Math.round(Number(sport.durationMinutes) || 30));
    const caloriesBurned = Math.max(0, Math.round(Number(sport.caloriesBurned) || 0));
    const list = this.getSportLibrary().filter(
      (item) => item.name.toLowerCase() !== name.toLowerCase()
    );
    list.unshift({ name, durationMinutes, caloriesBurned });
    writeJSON(KEYS.SPORT_LIBRARY, list.slice(0, 80));
  },

  updateSportInLibrary(originalName, sport) {
    const prevKey = String(originalName || "").trim().toLowerCase();
    const list = this.getSportLibrary().filter(
      (item) => item.name.toLowerCase() !== prevKey
    );
    writeJSON(KEYS.SPORT_LIBRARY, list);
    this.saveSportToLibrary(sport);
  },

  deleteSportFromLibrary(name) {
    const key = String(name || "").trim().toLowerCase();
    const list = this.getSportLibrary().filter(
      (item) => item.name.toLowerCase() !== key
    );
    writeJSON(KEYS.SPORT_LIBRARY, list);
  },

  getMealLibrary() {
    return readJSON(KEYS.MEAL_LIBRARY, []);
  },

  saveMealToLibrary(meal) {
    const name = String(meal.name || "").trim();
    if (!name || !Array.isArray(meal.items) || !meal.items.length) return;
    const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
    const items = meal.items.map((it) => {
      const qty = Math.max(0.1, Number(it.qty) || 1);
      const proteinG = round1(it.proteinG);
      const carbsG = round1(it.carbsG);
      const fatsG = round1(it.fatsG);
      const calories =
        Math.round(Number(it.calories)) ||
        Math.round(proteinG * 4 + carbsG * 4 + fatsG * 9);
      return {
        name: String(it.name || "").trim(),
        amount: String(it.amount || "").trim(),
        qty,
        proteinG,
        carbsG,
        fatsG,
        calories,
      };
    });
    const totalProteinG = round1(items.reduce((s, it) => s + it.proteinG * it.qty, 0));
    const totalCarbsG = round1(items.reduce((s, it) => s + it.carbsG * it.qty, 0));
    const totalFatsG = round1(items.reduce((s, it) => s + it.fatsG * it.qty, 0));
    const totalCalories = Math.round(items.reduce((s, it) => s + it.calories * it.qty, 0));
    const id =
      meal.id ||
      (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `meal-${Date.now()}-${Math.random().toString(16).slice(2)}`);

    const list = this.getMealLibrary().filter((m) => m.id !== id);
    list.unshift({
      id,
      name,
      items,
      totalCalories,
      totalProteinG,
      totalCarbsG,
      totalFatsG,
    });
    writeJSON(KEYS.MEAL_LIBRARY, list.slice(0, 80));
  },

  updateMealInLibrary(id, meal) {
    this.saveMealToLibrary({ ...meal, id });
  },

  deleteMealFromLibrary(id) {
    const list = this.getMealLibrary().filter((m) => m.id !== id);
    writeJSON(KEYS.MEAL_LIBRARY, list);
  },

  exportSnapshot() {
    return {
      profile: readJSON(KEYS.PROFILE, null),
      checkIns: readJSON(KEYS.CHECK_INS, []),
      dailyPlans: readJSON(KEYS.DAILY_PLANS, {}),
      customBaseCalories: readJSON(KEYS.CUSTOM_BASE_CALORIES, null),
      foodLibrary: readJSON(KEYS.FOOD_LIBRARY, []),
      mealLibrary: readJSON(KEYS.MEAL_LIBRARY, []),
      sportLibrary: readJSON(KEYS.SPORT_LIBRARY, null),
      chatHistory: readJSON(KEYS.CHAT_HISTORY, []),
    };
  },

  importSnapshot(data) {
    if (!data || typeof data !== "object") return;
    if (data.profile) writeJSON(KEYS.PROFILE, data.profile);
    if (Array.isArray(data.checkIns)) writeJSON(KEYS.CHECK_INS, data.checkIns);
    if (data.dailyPlans && typeof data.dailyPlans === "object") {
      writeJSON(KEYS.DAILY_PLANS, data.dailyPlans);
    }
    if (typeof data.customBaseCalories === "number") {
      writeJSON(KEYS.CUSTOM_BASE_CALORIES, data.customBaseCalories);
    }
    if (Array.isArray(data.foodLibrary)) {
      writeJSON(KEYS.FOOD_LIBRARY, data.foodLibrary);
    }
    if (Array.isArray(data.mealLibrary)) {
      writeJSON(KEYS.MEAL_LIBRARY, data.mealLibrary);
    }
    if (Array.isArray(data.sportLibrary)) {
      writeJSON(KEYS.SPORT_LIBRARY, data.sportLibrary);
    }
    if (Array.isArray(data.chatHistory)) {
      writeJSON(KEYS.CHAT_HISTORY, data.chatHistory);
    }
  },

  clearDietData() {
    [
      KEYS.PROFILE,
      KEYS.CHECK_INS,
      KEYS.DAILY_PLANS,
      KEYS.CUSTOM_BASE_CALORIES,
      KEYS.CHAT_HISTORY,
    ].forEach((key) => localStorage.removeItem(key));
  },

  clearAll() {
    Object.values(KEYS).forEach((key) => localStorage.removeItem(key));
  },
};
