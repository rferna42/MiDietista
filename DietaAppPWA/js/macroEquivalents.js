import { MealType } from "./models.js";

/**
 * Equivalencias aproximadas en peso/porción realista para que el usuario
 * sepa de un vistazo cómo alcanzar cada bloque de macros sin calcular nada.
 * Los factores son gramos de macronutriente por cada 1 g (o unidad) del alimento.
 */
const PROTEIN_OPTIONS = [
  {
    name: "pechuga de pollo (crudo)",
    factor: 0.22,
    unit: "g",
    roundTo: 10,
    meals: [MealType.LUNCH, MealType.DINNER],
    tags: ["carne"],
  },
  {
    name: "pescado blanco",
    factor: 0.18,
    unit: "g",
    roundTo: 10,
    meals: [MealType.LUNCH, MealType.DINNER],
    tags: ["pescado"],
  },
  {
    name: "atún al natural",
    factor: 0.24,
    unit: "g",
    roundTo: 10,
    meals: [MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK, MealType.LUNCH, MealType.DINNER],
    tags: ["pescado"],
  },
  {
    name: "huevos L",
    factor: 6.5,
    unit: "ud",
    roundTo: 1,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK, MealType.DINNER],
    tags: ["huevo"],
  },
  {
    name: "yogur griego 0%",
    factor: 0.1,
    unit: "g",
    roundTo: 25,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["lactosa", "lacteos"],
  },
  {
    name: "queso fresco batido",
    factor: 0.08,
    unit: "g",
    roundTo: 25,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["lactosa", "lacteos"],
  },
  {
    name: "tofu firme",
    factor: 0.14,
    unit: "g",
    roundTo: 10,
    meals: [MealType.LUNCH, MealType.DINNER, MealType.BREAKFAST],
    tags: ["soja"],
  },
];

const CARB_OPTIONS = [
  {
    name: "arroz o pasta (crudo)",
    factor: 0.75,
    unit: "g",
    roundTo: 5,
    meals: [MealType.LUNCH, MealType.DINNER],
    tags: ["gluten"],
  },
  {
    name: "patata (crudo)",
    factor: 0.18,
    unit: "g",
    roundTo: 20,
    meals: [MealType.LUNCH, MealType.DINNER],
    tags: [],
  },
  {
    name: "avena",
    factor: 0.65,
    unit: "g",
    roundTo: 5,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["gluten"],
  },
  {
    name: "pan integral",
    factor: 0.5,
    unit: "g",
    roundTo: 10,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["gluten"],
  },
  {
    name: "fruta (ej. plátano/manzana)",
    factor: 20,
    unit: "ud",
    roundTo: 0.5,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: [],
  },
  {
    name: "arroz cocido",
    factor: 0.28,
    unit: "g",
    roundTo: 10,
    meals: [MealType.LUNCH, MealType.DINNER],
    tags: [],
  },
];

const FAT_OPTIONS = [
  {
    name: "AOVE",
    factor: 1.0,
    unit: "g",
    roundTo: 5,
    meals: [MealType.LUNCH, MealType.DINNER, MealType.BREAKFAST],
    tags: [],
  },
  {
    name: "aguacate",
    factor: 0.15,
    unit: "g",
    roundTo: 10,
    meals: [MealType.BREAKFAST, MealType.LUNCH, MealType.DINNER, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: [],
  },
  {
    name: "frutos secos",
    factor: 0.55,
    unit: "g",
    roundTo: 5,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["frutos secos", "nueces", "almendras"],
  },
  {
    name: "crema de cacahuete",
    factor: 0.5,
    unit: "g",
    roundTo: 5,
    meals: [MealType.BREAKFAST, MealType.MID_MORNING_SNACK, MealType.AFTERNOON_SNACK],
    tags: ["cacahuete", "frutos secos"],
  },
];

function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isAllowed(option, allergies) {
  if (!allergies.length) return true;
  const normalizedAllergies = allergies.map(normalizeText);
  return !option.tags.some((tag) =>
    normalizedAllergies.some((allergy) => allergy.includes(tag) || tag.includes(allergy))
  );
}

function formatAmount(grams, option) {
  const raw = grams / option.factor;
  if (option.unit === "ud") {
    const rounded = Math.max(option.roundTo, Math.round(raw / option.roundTo) * option.roundTo);
    const label = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
    if (option.name === "huevos L") {
      return `${label} ${rounded === 1 ? "huevo L" : "huevos L"}`;
    }
    return `${label} ${option.name}`;
  }
  const rounded = Math.max(option.roundTo, Math.round(raw / option.roundTo) * option.roundTo);
  if (option.name === "AOVE") {
    const tbsp = Math.max(0.5, Math.round((grams / 10) * 2) / 2);
    const tbspLabel = Number.isInteger(tbsp) ? `${tbsp} cda` : `${String(tbsp).replace(".", ",")} cda`;
    return `${tbspLabel} AOVE (~${rounded} g)`;
  }
  return `${rounded} g ${option.name}`;
}

function pickExamples(options, mealType, grams, allergies, maxItems = 2) {
  if (!grams || grams <= 0) return "";
  const suitable = options.filter(
    (opt) => opt.meals.includes(mealType) && isAllowed(opt, allergies)
  );
  const pool = suitable.length ? suitable : options.filter((opt) => isAllowed(opt, allergies));
  const selected = pool.slice(0, maxItems);
  if (!selected.length) return "";
  return `Ej: ${selected.map((opt) => formatAmount(grams, opt)).join(" o ")}`;
}

function getProduceSuggestion(meal) {
  switch (meal.type) {
    case MealType.BREAKFAST:
      return {
        label: "Fruta",
        amount: "1 pieza (~150 g)",
        hint: "Ej: plátano, manzana, kiwi o un bol de frutos rojos",
      };
    case MealType.MID_MORNING_SNACK:
      return {
        label: "Fruta",
        amount: "1 pieza (~150 g)",
        hint: "Ej: manzana, pera, naranja o 2 mandarinas",
      };
    case MealType.LUNCH:
      return {
        label: "Verdura",
        amount: `~${meal.targetVeggiesG || 200} g`,
        hint: "Ej: ensalada variada, brócoli, judías verdes o calabacín",
      };
    case MealType.AFTERNOON_SNACK:
      return {
        label: "Fruta",
        amount: "1 pieza (~150 g)",
        hint: "Ej: pera, plátano, fresas o melocotón",
      };
    case MealType.DINNER:
      return {
        label: "Verdura",
        amount: `~${meal.targetVeggiesG || 200} g`,
        hint: "Ej: crema de verduras, espinacas, espárragos o pimientos",
      };
    default:
      return null;
  }
}

export function getMealMacroEquivalents(meal, allergies = []) {
  return {
    protein: pickExamples(PROTEIN_OPTIONS, meal.type, meal.targetProteinG, allergies, 2),
    carbs: pickExamples(CARB_OPTIONS, meal.type, meal.targetCarbsG, allergies, 2),
    fats: pickExamples(FAT_OPTIONS, meal.type, meal.targetFatsG, allergies, 2),
    produce: getProduceSuggestion(meal),
  };
}
