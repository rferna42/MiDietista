import { Goal, MealType, Sex } from "./models.js";

const MEAL_LABELS = Object.freeze({
  [MealType.BREAKFAST]: "Desayuno",
  [MealType.MID_MORNING_SNACK]: "Almuerzo",
  [MealType.LUNCH]: "Comida",
  [MealType.AFTERNOON_SNACK]: "Merienda",
  [MealType.DINNER]: "Cena",
});

const GOAL_LABELS = Object.freeze({
  [Goal.LOSE_WEIGHT]: "perder peso",
  [Goal.MAINTAIN]: "mantener peso",
  [Goal.GAIN_MUSCLE]: "ganar músculo",
});

const MEAL_SYSTEM_INSTRUCTION =
  "Eres un nutricionista práctico. Genera UNA única idea de plato sencilla, realista y casera que se ajuste a los macronutrientes indicados. Respeta estrictamente las alergias. Responde únicamente con un objeto JSON válido siguiendo el esquema proporcionado, sin texto adicional.";

const MEAL_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    prepTimeMinutes: { type: "INTEGER" },
    ingredients: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          amount: { type: "STRING" },
        },
        required: ["name", "amount"],
      },
    },
    steps: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    estimatedMacros: {
      type: "OBJECT",
      properties: {
        protein: { type: "NUMBER" },
        carbs: { type: "NUMBER" },
        fats: { type: "NUMBER" },
      },
      required: ["protein", "carbs", "fats"],
    },
  },
  required: ["title", "prepTimeMinutes", "ingredients", "steps", "estimatedMacros"],
};

const ASSISTANT_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "create_meal",
        description:
          "Crea una propuesta de comida compuesta (desayuno, almuerzo, comida, merienda o cena) para mostrar una tarjeta interactiva con botones 'Guardar en Mis comidas' y 'Añadir a Hoy'.",
        parameters: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING", description: "Nombre corto y claro de la comida" },
            mealType: {
              type: "STRING",
              enum: ["Breakfast", "MidMorningSnack", "Lunch", "AfternoonSnack", "Dinner"],
              description: "Momento del día para esta comida",
            },
            items: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  name: { type: "STRING" },
                  amount: { type: "STRING", description: "Ej. 150g, 1 unidad, 2 rebanadas" },
                  qty: { type: "NUMBER", description: "Cantidad multiplicadora, por defecto 1" },
                  proteinG: { type: "NUMBER" },
                  carbsG: { type: "NUMBER" },
                  fatsG: { type: "NUMBER" },
                  calories: { type: "NUMBER" },
                },
                required: ["name", "amount", "proteinG", "carbsG", "fatsG", "calories"],
              },
            },
          },
          required: ["name", "mealType", "items"],
        },
      },
      {
        name: "create_food",
        description:
          "Crea uno o varios alimentos individuales con sus macros por ración habitual para mostrar una tarjeta interactiva con el botón 'Guardar en Mis alimentos'.",
        parameters: {
          type: "OBJECT",
          properties: {
            foods: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  name: { type: "STRING" },
                  amount: { type: "STRING", description: "Ración habitual, ej. 100g, 125g, 1 unidad" },
                  proteinG: { type: "NUMBER" },
                  carbsG: { type: "NUMBER" },
                  fatsG: { type: "NUMBER" },
                  calories: { type: "NUMBER" },
                },
                required: ["name", "amount", "proteinG", "carbsG", "fatsG", "calories"],
              },
            },
          },
          required: ["foods"],
        },
      },
    ],
  },
];

export class GeminiService {
  static getEndpoint(settings = {}) {
    const rawModel = settings.geminiModel || "gemini-3.5-flash-lite";
    const model =
      rawModel === "gemini-2.5-flash" || rawModel === "gemini-2.5-flash-lite"
        ? "gemini-3.5-flash-lite"
        : rawModel;
    if (settings.geminiProxyUrl && settings.geminiProxyUrl.trim()) {
      return {
        url: settings.geminiProxyUrl.trim(),
        headers: { "Content-Type": "application/json" },
        isProxy: true,
        model,
      };
    }
    const apiKey = (settings.geminiApiKey || "").trim();
    if (!apiKey) return null;
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      headers: { "Content-Type": "application/json" },
      isProxy: false,
      model,
    };
  }

  static isConfigured(settings = {}) {
    return Boolean(this.getEndpoint(settings));
  }

  static buildMealPrompt(meal, profile) {
    const allergies = profile.allergiesAndRestrictions.length
      ? profile.allergiesAndRestrictions.join(", ")
      : "ninguna";
    return `Comida: ${MEAL_LABELS[meal.type] || meal.type}. Objetivo: ${meal.targetProteinG}g proteína, ${meal.targetCarbsG}g hidratos, ${meal.targetFatsG}g grasas, ~${meal.targetVeggiesG}g verdura. Alergias/Restricciones: ${allergies}.`;
  }

  static buildChatSystemInstruction({
    profile,
    latestCheckIn,
    plan,
    checkIns = [],
    recentPlans = [],
    foodLibrary = [],
    mealLibrary = [],
    sportLibrary = [],
    customBaseCalories = null,
  }) {
    const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
    const sexLabel = profile.sex === Sex.MALE ? "hombre" : "mujer";
    const age = profile.getAge();
    const goalLabel = GOAL_LABELS[profile.goal] || profile.goal;
    const dayType = plan.isTrainingDay ? "entrenamiento" : "descanso";
    const allergies = profile.allergiesAndRestrictions.length
      ? profile.allergiesAndRestrictions.join(", ")
      : "ninguna";

    const workoutsText =
      plan.loggedWorkouts && plan.loggedWorkouts.length > 0
        ? plan.loggedWorkouts
            .map((w) => `${w.name} (${w.durationMinutes} min, ~${w.caloriesBurned} kcal)`)
            .join(", ")
        : plan.isTrainingDay
          ? "entrenamiento sin deporte específico (+250 kcal por defecto)"
          : "ninguno";

    const totalMacrosKcal =
      plan.targetProteinG * 4 + plan.targetCarbsG * 4 + plan.targetFatsG * 9;

    let consumedCalories = 0;
    let consumedProteinG = 0;
    let consumedCarbsG = 0;
    let consumedFatsG = 0;

    const mealLines = plan.meals.map((meal) => {
      const label = MEAL_LABELS[meal.type] || meal.type;
      const mealMacrosKcal =
        meal.targetProteinG * 4 + meal.targetCarbsG * 4 + meal.targetFatsG * 9;
      const mealTargetKcal =
        totalMacrosKcal > 0
          ? Math.round((mealMacrosKcal / totalMacrosKcal) * plan.targetCalories)
          : Math.round(mealMacrosKcal);
      const status = meal.isCompleted ? "Realizada" : "Pendiente";

      if (meal.loggedFoods && meal.loggedFoods.length > 0) {
        const totals = meal.getLoggedTotals();
        consumedCalories += totals.calories;
        consumedProteinG += totals.proteinG;
        consumedCarbsG += totals.carbsG;
        consumedFatsG += totals.fatsG;

        const itemsText = meal.loggedFoods
          .map(
            (f) =>
              `${f.name}${f.amount ? ` (${f.amount})` : ""}: ${f.calories} kcal (P ${f.proteinG}g, C ${f.carbsG}g, G ${f.fatsG}g)`
          )
          .join("; ");

        return `- ${label} [${status}] (obj: ~${mealTargetKcal} kcal | P ${meal.targetProteinG}g, C ${meal.targetCarbsG}g, G ${meal.targetFatsG}g) → Registrado (${totals.calories} kcal | P ${totals.proteinG}g, C ${totals.carbsG}g, G ${totals.fatsG}g): ${itemsText}`;
      }

      if (meal.isCompleted && totalMacrosKcal > 0) {
        consumedCalories += mealTargetKcal;
        consumedProteinG += meal.targetProteinG;
        consumedCarbsG += meal.targetCarbsG;
        consumedFatsG += meal.targetFatsG;
        return `- ${label} [Realizada sin detalle de alimentos] (estimado por objetivo: ~${mealTargetKcal} kcal | P ${meal.targetProteinG}g, C ${meal.targetCarbsG}g, G ${meal.targetFatsG}g)`;
      }

      return `- ${label} [Pendiente] (obj: ~${mealTargetKcal} kcal | P ${meal.targetProteinG}g, C ${meal.targetCarbsG}g, G ${meal.targetFatsG}g): sin alimentos registrados`;
    });

    const remainingCalories = Math.round(plan.targetCalories - consumedCalories);
    const remainingP = round1(plan.targetProteinG - consumedProteinG);
    const remainingC = round1(plan.targetCarbsG - consumedCarbsG);
    const remainingF = round1(plan.targetFatsG - consumedFatsG);

    const waterGlasses = plan.waterGlasses || 0;
    const waterMl = waterGlasses * 250;

    // Evolución (check-ins)
    let evolutionText = "Solo hay 1 registro inicial.";
    if (checkIns.length > 0) {
      const recentCheckIns = checkIns.slice(-8);
      const lines = recentCheckIns.map((c) => {
        const d = c.date instanceof Date ? c.date : new Date(c.date);
        const dateStr = d.toISOString().slice(0, 10);
        const bf = c.calculatedBodyFatPct != null ? `, grasa ${round1(c.calculatedBodyFatPct)}%` : "";
        return `${dateStr}: ${c.weightKg}kg, cintura ${c.waistCm}cm${bf}`;
      });
      if (checkIns.length >= 2) {
        const first = checkIns[0];
        const last = checkIns[checkIns.length - 1];
        const wDiff = round1(last.weightKg - first.weightKg);
        const waistDiff = round1(last.waistCm - first.waistCm);
        lines.push(`Tendencia total: peso ${wDiff > 0 ? "+" : ""}${wDiff}kg, cintura ${waistDiff > 0 ? "+" : ""}${waistDiff}cm.`);
      }
      evolutionText = lines.join(" | ");
    }

    // Días recientes
    const recentDaysLines = recentPlans.slice(-6).map(({ dateKey, plan: dp }) => {
      const totals = dp.meals.reduce(
        (acc, m) => {
          if (m.loggedFoods && m.loggedFoods.length > 0) {
            const t = m.getLoggedTotals();
            acc.kcal += t.calories;
            acc.logged = true;
          }
          return acc;
        },
        { kcal: 0, logged: false }
      );
      const trainTag = dp.isTrainingDay ? "entreno" : "descanso";
      const kcalTag = totals.logged ? `${totals.kcal}/${dp.targetCalories} kcal` : `obj ${dp.targetCalories} kcal (sin registro)`;
      const waterTag = dp.waterGlasses ? `, agua ${dp.waterGlasses * 250}ml` : "";
      return `${dateKey} (${trainTag}): ${kcalTag}${waterTag}`;
    });

    // Biblioteca de alimentos
    const foodsText =
      foodLibrary.length > 0
        ? foodLibrary
            .slice(0, 60)
            .map(
              (f) =>
                `${f.name}${f.amount ? ` (${f.amount})` : ""}: ${f.calories} kcal, P ${f.proteinG}g, C ${f.carbsG}g, G ${f.fatsG}g`
            )
            .join(" | ")
        : "ninguno guardado aún";

    // Biblioteca de comidas compuestas
    const mealsLibText =
      mealLibrary.length > 0
        ? mealLibrary
            .slice(0, 30)
            .map((m) => {
              const ing = (m.items || []).map((i) => `${i.name}${i.qty && i.qty !== 1 ? ` x${i.qty}` : ""}`).join(", ");
              return `${m.name} (${m.totalCalories} kcal, P ${m.totalProteinG}g, C ${m.totalCarbsG}g, G ${m.totalFatsG}g${ing ? `; ing: ${ing}` : ""})`;
            })
            .join(" | ")
        : "ninguna guardada aún";

    // Biblioteca de deportes
    const sportsLibText =
      sportLibrary.length > 0
        ? sportLibrary
            .slice(0, 25)
            .map((s) => `${s.name} (${s.durationMinutes} min, ~${s.caloriesBurned} kcal)`)
            .join(" | ")
        : "ninguno";

    const namePart = profile.name ? `Nombre: ${profile.name}. ` : "";
    const basePart =
      typeof customBaseCalories === "number"
        ? ` Calorías base actuales (descanso/recalibradas): ${customBaseCalories} kcal.`
        : "";

    return [
      "Eres el asistente nutricional inteligente de MiDietista. Sé cercano, práctico, claro y conciso. Tienes acceso a TODOS los apartados de la app (Hoy, Alimentos, Comidas guardadas, Deporte, Evolución e historial reciente); úsalos directamente sin pedir al usuario que repita datos que ya están aquí.",
      `PERFIL: ${namePart}${sexLabel}, ${age} años, ${profile.heightCm}cm, ${latestCheckIn.weightKg}kg, cintura ${latestCheckIn.waistCm}cm. Objetivo: ${goalLabel}. Alergias/restricciones: ${allergies}.${basePart}`,
      `HOY (${dayType}): Deportes registrados: ${workoutsText}.`,
      `Objetivo diario: ${plan.targetCalories} kcal (Proteínas ${plan.targetProteinG}g, Carbos ${plan.targetCarbsG}g, Grasas ${plan.targetFatsG}g).`,
      `Consumido: ${Math.round(consumedCalories)} kcal (Proteínas ${round1(consumedProteinG)}g, Carbos ${round1(consumedCarbsG)}g, Grasas ${round1(consumedFatsG)}g).`,
      `Restante: ${remainingCalories} kcal (Proteínas ${remainingP}g, Carbos ${remainingC}g, Grasas ${remainingF}g).`,
      `Agua hoy: ${waterGlasses} vaso${waterGlasses === 1 ? "" : "s"} (${waterMl} ml / 2000 ml objetivo).`,
      `Comidas de hoy:\n${mealLines.join("\n")}`,
      `EVOLUCIÓN (check-ins): ${evolutionText}`,
      `HISTORIAL RECIENTE:\n${recentDaysLines.length ? recentDaysLines.join("\n") : "sin días previos registrados"}`,
      `MIS ALIMENTOS GUARDADOS (${foodLibrary.length}): ${foodsText}`,
      `MIS COMIDAS GUARDADAS (${mealLibrary.length}): ${mealsLibText}`,
      `MIS DEPORTES GUARDADOS (${sportLibrary.length}): ${sportsLibText}`,
      "",
      "CREACIÓN DE COMIDAS Y ALIMENTOS (HERRAMIENTAS OBLIGATORIAS):",
      "- Cuando el usuario te pida crear, diseñar, preparar o guardar una nueva comida (desayuno, almuerzo, comida, merienda o cena), DEBES invocar la herramienta `create_meal` con sus ingredientes y macros. NUNCA digas que has puesto un botón si no has invocado la herramienta `create_meal`.",
      "- Cuando el usuario te pida crear, registrar, añadir o guardar uno o varios alimentos individuales en 'Mis alimentos', DEBES invocar la herramienta `create_food` con su ración habitual y macros. NUNCA digas que has puesto un botón si no has invocado la herramienta `create_food`.",
      "- Prioriza alimentos de 'MIS ALIMENTOS GUARDADOS' usando sus macros reales cuando encajen, respeta SIEMPRE las alergias del usuario y asegúrate de que `calories` coincida con `4*P + 4*C + 9*G`.",
      "- Si el usuario solo hace una pregunta informativa sin pedir crear comidas ni alimentos, responde en texto normal sin invocar herramientas.",
    ].join("\n");
  }

  static async callGeminiParts({ settings, body }) {
    const endpoint = this.getEndpoint(settings);
    if (!endpoint) {
      throw new Error(
        "Configura tu API key de Gemini o una URL de proxy en Ajustes (⚙️) para usar esta función."
      );
    }

    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: endpoint.headers,
      body: JSON.stringify(endpoint.isProxy ? { model: endpoint.model, ...body } : body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err = new Error(
        `Error de Gemini (${res.status}): ${errText.slice(0, 180) || res.statusText}`
      );
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts) || parts.length === 0) {
      throw new Error("Gemini devolvió una respuesta vacía.");
    }
    return parts;
  }

  static async callGemini({ settings, body }) {
    const parts = await this.callGeminiParts({ settings, body });
    const text = parts
      .map((p) => p?.text || "")
      .filter(Boolean)
      .join("\n\n");
    if (!text) {
      throw new Error("Gemini devolvió una respuesta vacía.");
    }
    return text;
  }

  static async suggestMeal({ meal, profile, settings }) {
    const prompt = this.buildMealPrompt(meal, profile);
    const body = {
      system_instruction: { parts: [{ text: MEAL_SYSTEM_INSTRUCTION }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: MEAL_RESPONSE_SCHEMA,
        temperature: 0.7,
      },
    };

    const rawText = await this.callGemini({ settings, body });
    const parsed = JSON.parse(rawText);
    return parsed;
  }

  static async sendChatMessage({
    history,
    profile,
    latestCheckIn,
    plan,
    checkIns = [],
    recentPlans = [],
    foodLibrary = [],
    mealLibrary = [],
    sportLibrary = [],
    customBaseCalories = null,
    settings,
  }) {
    const systemText = this.buildChatSystemInstruction({
      profile,
      latestCheckIn,
      plan,
      checkIns,
      recentPlans,
      foodLibrary,
      mealLibrary,
      sportLibrary,
      customBaseCalories,
    });
    const contents = history.slice(-12).map((msg) => ({
      role: msg.role === "assistant" ? "model" : "user",
      parts: [{ text: msg.text || "..." }],
    }));

    const baseBody = {
      system_instruction: { parts: [{ text: systemText }] },
      contents,
      generationConfig: {
        temperature: 0.6,
      },
    };

    let parts;
    try {
      parts = await this.callGeminiParts({
        settings,
        body: {
          ...baseBody,
          tools: ASSISTANT_TOOLS,
        },
      });
    } catch (err) {
      // Fallback if a custom proxy/model rejects functionDeclarations
      if (err && err.status === 400) {
        const fallbackSystem = [
          systemText,
          "",
          "Si no dispones de herramientas nativas, añade al final del mensaje un bloque ```create_meal o ```create_food con JSON válido.",
        ].join("\n");
        parts = await this.callGeminiParts({
          settings,
          body: {
            ...baseBody,
            system_instruction: { parts: [{ text: fallbackSystem }] },
          },
        });
      } else {
        throw err;
      }
    }

    const textParts = [];
    const toolMeals = [];
    const toolFoods = [];

    for (const part of parts) {
      if (typeof part?.text === "string" && part.text.trim()) {
        textParts.push(part.text.trim());
      }
      const fc = part?.functionCall;
      if (fc && fc.name === "create_meal" && fc.args) {
        toolMeals.push(fc.args);
      } else if (fc && fc.name === "create_food" && fc.args) {
        if (Array.isArray(fc.args.foods)) {
          toolFoods.push(...fc.args.foods);
        } else {
          toolFoods.push(fc.args);
        }
      }
    }

    return {
      text: textParts.join("\n\n"),
      toolMeals,
      toolFoods,
    };
  }
}
