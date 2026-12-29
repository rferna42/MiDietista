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

  static buildChatSystemInstruction({ profile, latestCheckIn, plan }) {
    const sexLabel = profile.sex === Sex.MALE ? "hombre" : "mujer";
    const age = profile.getAge();
    const goalLabel = GOAL_LABELS[profile.goal] || profile.goal;
    const dayType = plan.isTrainingDay ? "entrenamiento" : "descanso";
    const allergies = profile.allergiesAndRestrictions.length
      ? profile.allergiesAndRestrictions.join(", ")
      : "ninguna";
    const completedMeals = plan.meals
      .filter((m) => m.isCompleted)
      .map((m) => MEAL_LABELS[m.type] || m.type);

    return `Eres el asistente nutricional de la app. Sé conciso, práctico y directo. Contexto actual del usuario: ${sexLabel}, ${age} años, ${latestCheckIn.weightKg}kg, objetivo: ${goalLabel}. Hoy es día de ${dayType}. Calorías objetivo de hoy: ${plan.targetCalories} kcal. Restricciones: ${allergies}. Comidas ya marcadas como completadas hoy: ${completedMeals.length ? completedMeals.join(", ") : "ninguna"}. Responde a su duda basándote en estos datos.`;
  }

  static async callGemini({ settings, body }) {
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
      throw new Error(`Error de Gemini (${res.status}): ${errText.slice(0, 180) || res.statusText}`);
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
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

  static async sendChatMessage({ history, profile, latestCheckIn, plan, settings }) {
    const systemText = this.buildChatSystemInstruction({ profile, latestCheckIn, plan });
    const contents = history.slice(-12).map((msg) => ({
      role: msg.role === "assistant" ? "model" : "user",
      parts: [{ text: msg.text }],
    }));

    const body = {
      system_instruction: { parts: [{ text: systemText }] },
      contents,
      generationConfig: {
        temperature: 0.6,
      },
    };

    return this.callGemini({ settings, body });
  }
}
