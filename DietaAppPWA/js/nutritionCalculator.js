import {
  ActivityLevel,
  DailyPlan,
  Goal,
  MealBlock,
  MealType,
  Sex,
} from "./models.js";

const ACTIVITY_FACTORS = Object.freeze({
  [ActivityLevel.SEDENTARY]: 1.2,
  [ActivityLevel.LIGHT]: 1.375,
  [ActivityLevel.MODERATE]: 1.55,
  [ActivityLevel.ACTIVE]: 1.725,
});

const GOAL_MULTIPLIERS = Object.freeze({
  [Goal.LOSE_WEIGHT]: 0.8,
  [Goal.MAINTAIN]: 1.0,
  [Goal.GAIN_MUSCLE]: 1.12,
});

const MIN_CALORIES = Object.freeze({
  [Sex.MALE]: 1500,
  [Sex.FEMALE]: 1200,
});

const MEAL_SPLIT = Object.freeze([
  { type: MealType.BREAKFAST, ratio: 0.2, veggiesG: 0, isMain: false },
  { type: MealType.MID_MORNING_SNACK, ratio: 0.1, veggiesG: 0, isMain: false },
  { type: MealType.LUNCH, ratio: 0.35, veggiesG: 200, isMain: true },
  { type: MealType.AFTERNOON_SNACK, ratio: 0.1, veggiesG: 0, isMain: false },
  { type: MealType.DINNER, ratio: 0.25, veggiesG: 200, isMain: true },
]);

const TRAINING_DAY_EXTRA_KCAL = 250;
const RECALIBRATION_STEP_KCAL = 100;
const MIN_MAIN_MEAL_PROTEIN_G = 30;
const DEFAULT_PROTEIN_G_PER_KG = 1.9;
const FAT_CALORIE_RATIO = 0.25;

export class NutritionCalculator {
  static calculateBMR({ weightKg, heightCm, ageYears, sex }) {
    const base = 10 * weightKg + 6.25 * heightCm - 5 * ageYears;
    return sex === Sex.MALE ? base + 5 : base - 161;
  }

  static getActivityFactor(activityLevel) {
    return ACTIVITY_FACTORS[activityLevel] ?? ACTIVITY_FACTORS[ActivityLevel.LIGHT];
  }

  static calculateTDEE({ weightKg, heightCm, ageYears, sex, activityLevel }) {
    const bmr = this.calculateBMR({ weightKg, heightCm, ageYears, sex });
    return Math.round(bmr * this.getActivityFactor(activityLevel));
  }

  static applySafetyFloor(calories, sex) {
    const floor = MIN_CALORIES[sex] ?? MIN_CALORIES[Sex.FEMALE];
    return Math.max(Math.round(calories), floor);
  }

  static calculateTargetCalories({
    weightKg,
    heightCm,
    ageYears,
    sex,
    activityLevel,
    goal,
    isTrainingDay = false,
  }) {
    const tdee = this.calculateTDEE({
      weightKg,
      heightCm,
      ageYears,
      sex,
      activityLevel,
    });
    const multiplier = GOAL_MULTIPLIERS[goal] ?? GOAL_MULTIPLIERS[Goal.MAINTAIN];
    let target = Math.round(tdee * multiplier);

    if (goal === Goal.LOSE_WEIGHT) {
      target = this.applySafetyFloor(target, sex);
    }

    if (isTrainingDay) {
      target += TRAINING_DAY_EXTRA_KCAL;
    }

    return target;
  }

  static calculateMacros({
    targetCalories,
    weightKg,
    proteinPerKg = DEFAULT_PROTEIN_G_PER_KG,
  }) {
    const proteinG = Math.round(weightKg * proteinPerKg);
    const fatsG = Math.round((targetCalories * FAT_CALORIE_RATIO) / 9);
    const remainingCalories = Math.max(0, targetCalories - proteinG * 4 - fatsG * 9);
    const carbsG = Math.round(remainingCalories / 4);

    return {
      calories: Math.round(targetCalories),
      proteinG,
      carbsG,
      fatsG,
    };
  }

  static adjustMacrosForTrainingDay(baseMacros, isTrainingDay, extraCalories = null) {
    if (!isTrainingDay) {
      return { ...baseMacros };
    }
    const addedKcal =
      extraCalories !== null && Number.isFinite(Number(extraCalories)) && Number(extraCalories) > 0
        ? Math.round(Number(extraCalories))
        : TRAINING_DAY_EXTRA_KCAL;
    const extraCarbsG = Math.round(addedKcal / 4);
    return {
      calories: baseMacros.calories + addedKcal,
      proteinG: baseMacros.proteinG,
      carbsG: baseMacros.carbsG + extraCarbsG,
      fatsG: baseMacros.fatsG,
    };
  }

  static distributeProteinWithMainMealFloor(totalProteinG) {
    const weights = MEAL_SPLIT.map((m) => m.ratio);
    const allocation = MEAL_SPLIT.map((m) => Math.round(totalProteinG * m.ratio));

    const mainIndices = MEAL_SPLIT.map((m, i) => (m.isMain ? i : -1)).filter((i) => i >= 0);
    const snackIndices = MEAL_SPLIT.map((m, i) => (!m.isMain ? i : -1)).filter((i) => i >= 0);

    // Ensure main meals (Lunch, Dinner) hit >= 30g when total daily protein allows it
    let deficit = 0;
    for (const idx of mainIndices) {
      if (allocation[idx] < MIN_MAIN_MEAL_PROTEIN_G) {
        deficit += MIN_MAIN_MEAL_PROTEIN_G - allocation[idx];
        allocation[idx] = MIN_MAIN_MEAL_PROTEIN_G;
      }
    }

    if (deficit > 0) {
      const snackRatioSum = snackIndices.reduce((acc, idx) => acc + weights[idx], 0);
      for (const idx of snackIndices) {
        const share = Math.round(deficit * (weights[idx] / snackRatioSum));
        allocation[idx] = Math.max(0, allocation[idx] - share);
      }
    }

    // Rebalance rounding difference on the largest meal (Lunch)
    const diff = totalProteinG - allocation.reduce((sum, g) => sum + g, 0);
    if (diff !== 0) {
      allocation[2] = Math.max(0, allocation[2] + diff);
    }

    return allocation;
  }

  static distributeMeals({ proteinG, carbsG, fatsG }) {
    const proteinPerMeal = this.distributeProteinWithMainMealFloor(proteinG);

    const carbsPerMeal = MEAL_SPLIT.map((m) => Math.round(carbsG * m.ratio));
    const fatsPerMeal = MEAL_SPLIT.map((m) => Math.round(fatsG * m.ratio));

    const carbsDiff = carbsG - carbsPerMeal.reduce((sum, g) => sum + g, 0);
    if (carbsDiff !== 0) carbsPerMeal[2] = Math.max(0, carbsPerMeal[2] + carbsDiff);

    const fatsDiff = fatsG - fatsPerMeal.reduce((sum, g) => sum + g, 0);
    if (fatsDiff !== 0) fatsPerMeal[2] = Math.max(0, fatsPerMeal[2] + fatsDiff);

    return MEAL_SPLIT.map(
      (slot, idx) =>
        new MealBlock({
          type: slot.type,
          targetProteinG: proteinPerMeal[idx],
          targetCarbsG: carbsPerMeal[idx],
          targetFatsG: fatsPerMeal[idx],
          targetVeggiesG: slot.veggiesG,
        })
    );
  }

  static buildDailyPlan({
    userProfile,
    latestCheckIn,
    date = new Date(),
    isTrainingDay = null,
    trainingExtraCalories = null,
    baseCaloriesOverride = null,
    proteinPerKg = DEFAULT_PROTEIN_G_PER_KG,
  }) {
    const trainingDay =
      isTrainingDay !== null ? Boolean(isTrainingDay) : userProfile.isTrainingDay(date);

    const baseCalories =
      baseCaloriesOverride !== null
        ? Math.round(baseCaloriesOverride)
        : this.calculateTargetCalories({
            weightKg: latestCheckIn.weightKg,
            heightCm: userProfile.heightCm,
            ageYears: userProfile.getAge(date),
            sex: userProfile.sex,
            activityLevel: userProfile.activityLevel,
            goal: userProfile.goal,
            isTrainingDay: false,
          });

    const baseMacros = this.calculateMacros({
      targetCalories: baseCalories,
      weightKg: latestCheckIn.weightKg,
      proteinPerKg,
    });

    const dailyMacros = this.adjustMacrosForTrainingDay(
      baseMacros,
      trainingDay,
      trainingExtraCalories
    );
    const meals = this.distributeMeals(dailyMacros);

    return new DailyPlan({
      date,
      isTrainingDay: trainingDay,
      targetCalories: dailyMacros.calories,
      targetProteinG: dailyMacros.proteinG,
      targetCarbsG: dailyMacros.carbsG,
      targetFatsG: dailyMacros.fatsG,
      meals,
    });
  }

  static recalibrateBiweekly({ previousCheckIn, currentCheckIn, goal, sex }) {
    const baseCalories = previousCheckIn.calculatedDailyCalories;
    let delta = 0;

    if (goal === Goal.LOSE_WEIGHT) {
      const weightDropped = currentCheckIn.weightKg < previousCheckIn.weightKg;
      const waistDropped = currentCheckIn.waistCm < previousCheckIn.waistCm;
      if (!weightDropped && !waistDropped) {
        delta = -RECALIBRATION_STEP_KCAL;
      }
    } else if (goal === Goal.GAIN_MUSCLE) {
      const weightIncreased = currentCheckIn.weightKg > previousCheckIn.weightKg;
      if (!weightIncreased) {
        delta = RECALIBRATION_STEP_KCAL;
      }
    }

    const adjusted = baseCalories + delta;
    if (goal === Goal.LOSE_WEIGHT) {
      return this.applySafetyFloor(adjusted, sex);
    }
    return Math.round(adjusted);
  }

  /**
   * Fórmula US Navy (medidas en cm). Devuelve % redondeado a 1 decimal o null si faltan datos.
   */
  static calculateBodyFatUSNavy({ sex, heightCm, waistCm, neckCm, hipCm = null }) {
    if (!heightCm || !waistCm || !neckCm) return null;
    if (sex === Sex.MALE) {
      if (waistCm <= neckCm) return null;
      const bf =
        495 /
          (1.0324 -
            0.19077 * Math.log10(waistCm - neckCm) +
            0.15456 * Math.log10(heightCm)) -
        450;
      return Math.max(3, Math.min(60, Math.round(bf * 10) / 10));
    }
    if (!hipCm || waistCm + hipCm <= neckCm) return null;
    const bf =
      495 /
        (1.29579 -
          0.35004 * Math.log10(waistCm + hipCm - neckCm) +
          0.221 * Math.log10(heightCm)) -
      450;
    return Math.max(8, Math.min(65, Math.round(bf * 10) / 10));
  }
}
