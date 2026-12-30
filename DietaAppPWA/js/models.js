export const Sex = Object.freeze({
  MALE: "Male",
  FEMALE: "Female",
});

export const Goal = Object.freeze({
  LOSE_WEIGHT: "LoseWeight",
  MAINTAIN: "Maintain",
  GAIN_MUSCLE: "GainMuscle",
});

export const ActivityLevel = Object.freeze({
  SEDENTARY: "Sedentary",
  LIGHT: "Light",
  MODERATE: "Moderate",
  ACTIVE: "Active",
});

export const MealType = Object.freeze({
  BREAKFAST: "Breakfast",
  MID_MORNING_SNACK: "MidMorningSnack",
  LUNCH: "Lunch",
  AFTERNOON_SNACK: "AfternoonSnack",
  DINNER: "Dinner",
});

export const WorkoutFocus = Object.freeze({
  FULL_BODY: "FullBody",
  CARDIO_SOFT: "CardioSoft",
  CORE: "Core",
  MOBILITY: "Mobility",
});

function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function toDate(value) {
  if (value instanceof Date) return value;
  return value ? new Date(value) : new Date();
}

export class UserProfile {
  constructor({
    id = generateId(),
    name = "",
    birthDate,
    sex = Sex.MALE,
    heightCm,
    goal = Goal.MAINTAIN,
    activityLevel = ActivityLevel.LIGHT,
    trainingDaysPerWeek = 0,
    trainingDaysList = [],
    allergiesAndRestrictions = [],
    createdAt = new Date(),
  } = {}) {
    this.id = id;
    this.name = name;
    this.birthDate = toDate(birthDate);
    this.sex = sex;
    this.heightCm = Number(heightCm);
    this.goal = goal;
    this.activityLevel = activityLevel;
    this.trainingDaysPerWeek = Number(trainingDaysPerWeek);
    this.trainingDaysList = [...trainingDaysList];
    this.allergiesAndRestrictions = [...allergiesAndRestrictions];
    this.createdAt = toDate(createdAt);
  }

  getAge(referenceDate = new Date()) {
    const ref = toDate(referenceDate);
    let age = ref.getFullYear() - this.birthDate.getFullYear();
    const monthDiff = ref.getMonth() - this.birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && ref.getDate() < this.birthDate.getDate())) {
      age -= 1;
    }
    return age;
  }

  isTrainingDay(date = new Date()) {
    const day = toDate(date).getDay(); // 0=Dom, 1=Lun, ..., 6=Sab
    const isoDay = day === 0 ? 7 : day; // 1=Lun ... 7=Dom
    return this.trainingDaysList.includes(isoDay);
  }

  toJSON() {
    return {
      ...this,
      birthDate: this.birthDate.toISOString(),
      createdAt: this.createdAt.toISOString(),
    };
  }
}

export class BodyCheckIn {
  constructor({
    id = generateId(),
    date = new Date(),
    weightKg,
    waistCm,
    chestCm = null,
    neckCm = null,
    hipCm = null,
    quadsCm = null,
    bicepsCm = null,
    calculatedBodyFatPct = null,
    calculatedDailyCalories = 0,
  } = {}) {
    this.id = id;
    this.date = toDate(date);
    this.weightKg = Number(weightKg);
    this.waistCm = Number(waistCm);
    this.chestCm = chestCm !== null ? Number(chestCm) : null;
    this.neckCm = neckCm !== null ? Number(neckCm) : null;
    this.hipCm = hipCm !== null ? Number(hipCm) : null;
    this.quadsCm = quadsCm !== null ? Number(quadsCm) : null;
    this.bicepsCm = bicepsCm !== null ? Number(bicepsCm) : null;
    this.calculatedBodyFatPct =
      calculatedBodyFatPct !== null ? Number(calculatedBodyFatPct) : null;
    this.calculatedDailyCalories = Math.round(Number(calculatedDailyCalories));
  }

  toJSON() {
    return {
      ...this,
      date: this.date.toISOString(),
    };
  }
}

export class MealBlock {
  constructor({
    id = generateId(),
    type,
    targetProteinG = 0,
    targetCarbsG = 0,
    targetFatsG = 0,
    targetVeggiesG = 0,
    isCompleted = false,
    lastSuggestedRecipeJSON = null,
    loggedFoods = [],
  } = {}) {
    this.id = id;
    this.type = type;
    this.targetProteinG = Math.round(Number(targetProteinG));
    this.targetCarbsG = Math.round(Number(targetCarbsG));
    this.targetFatsG = Math.round(Number(targetFatsG));
    this.targetVeggiesG = Math.round(Number(targetVeggiesG));
    this.isCompleted = Boolean(isCompleted);
    this.lastSuggestedRecipeJSON = lastSuggestedRecipeJSON;
    this.loggedFoods = Array.isArray(loggedFoods)
      ? loggedFoods.map((item) => ({
          id: item.id || generateId(),
          name: String(item.name || "").trim(),
          amount: String(item.amount || "").trim(),
          proteinG: Math.round(Number(item.proteinG) * 10) / 10 || 0,
          carbsG: Math.round(Number(item.carbsG) * 10) / 10 || 0,
          fatsG: Math.round(Number(item.fatsG) * 10) / 10 || 0,
          calories:
            Math.round(Number(item.calories)) ||
            Math.round(
              (Number(item.proteinG) || 0) * 4 +
                (Number(item.carbsG) || 0) * 4 +
                (Number(item.fatsG) || 0) * 9
            ),
        }))
      : [];
  }

  getLoggedTotals() {
    return this.loggedFoods.reduce(
      (acc, f) => ({
        proteinG: Math.round((acc.proteinG + f.proteinG) * 10) / 10,
        carbsG: Math.round((acc.carbsG + f.carbsG) * 10) / 10,
        fatsG: Math.round((acc.fatsG + f.fatsG) * 10) / 10,
        calories: Math.round(acc.calories + f.calories),
      }),
      { proteinG: 0, carbsG: 0, fatsG: 0, calories: 0 }
    );
  }

  toJSON() {
    return {
      ...this,
      loggedFoods: this.loggedFoods.map((f) => ({ ...f })),
    };
  }
}

export class DailyPlan {
  constructor({
    id = generateId(),
    date = new Date(),
    isTrainingDay = false,
    targetCalories = 0,
    targetProteinG = 0,
    targetCarbsG = 0,
    targetFatsG = 0,
    workoutCompleted = false,
    loggedWorkouts = [],
    waterGlasses = 0,
    meals = [],
  } = {}) {
    this.id = id;
    this.date = toDate(date);
    this.isTrainingDay = Boolean(isTrainingDay);
    this.targetCalories = Math.round(Number(targetCalories));
    this.targetProteinG = Math.round(Number(targetProteinG));
    this.targetCarbsG = Math.round(Number(targetCarbsG));
    this.targetFatsG = Math.round(Number(targetFatsG));
    this.workoutCompleted = Boolean(workoutCompleted);
    this.waterGlasses = Math.max(0, Math.round(Number(waterGlasses) || 0));
    this.loggedWorkouts = Array.isArray(loggedWorkouts)
      ? loggedWorkouts.map((w) => ({
          id: w.id || generateId(),
          name: String(w.name || "").trim(),
          durationMinutes: Math.max(1, Math.round(Number(w.durationMinutes) || 30)),
          caloriesBurned: Math.max(0, Math.round(Number(w.caloriesBurned) || 0)),
        }))
      : [];
    this.meals = meals.map((m) => (m instanceof MealBlock ? m : new MealBlock(m)));
  }

  getBurnedCalories() {
    return this.loggedWorkouts.reduce((sum, w) => sum + (Number(w.caloriesBurned) || 0), 0);
  }

  getWaterMl() {
    return this.waterGlasses * 250;
  }

  toJSON() {
    return {
      ...this,
      date: this.date.toISOString(),
      loggedWorkouts: this.loggedWorkouts.map((w) => ({ ...w })),
      meals: this.meals.map((m) => m.toJSON()),
    };
  }
}

export class HomeWorkout {
  constructor({
    id = generateId(),
    title = "",
    durationMinutes = 20,
    focus = WorkoutFocus.FULL_BODY,
    exercises = [],
  } = {}) {
    this.id = id;
    this.title = title;
    this.durationMinutes = Number(durationMinutes);
    this.focus = focus;
    this.exercises = [...exercises];
  }

  toJSON() {
    return { ...this };
  }
}
