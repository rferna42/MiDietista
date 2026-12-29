## Estructura del Repositorio y Stack Técnico
Repositorio con las dos versiones de la app (sincronizadas o independientes, según se indique):

1. `DietaApp/` — App nativa para **iOS 17+** con **SwiftUI**, **Swift Charts** (para evolución de peso y medidas) y **Firebase** (Firestore + Auth) via Swift Package Manager. Lista para abrir en Xcode en Mac.
2. `DietaAppPWA/` — **Progressive Web App (PWA)** optimizada para iOS (Safari → Compartir → Añadir a pantalla de inicio), sin dependencias de build pesadas (HTML/CSS/JS vanilla o el stack ligero que prefieras), conectada a **Firebase** (Firestore + Auth) y desplegable con **Firebase Hosting**.
   - Debe incluir `manifest.json` (`display: standalone`), meta-etiquetas de iOS (`apple-mobile-web-app-capable`) y soporte para `env(safe-area-inset-*)`.

## Reglas de Desarrollo para el Agente
- Empieza construyendo primero una versión (por ejemplo, `DietaAppPWA/` para probar la lógica y el despliegue rápido en iPhone) y solo cuando te lo indique, porta la misma lógica a `DietaApp/` (SwiftUI).
- No escribas explicaciones largas. Entrega solo el código necesario y no reescribas archivos completos si solo hay que modificar una función.

1. Definición General del Proyecto

Nombre provisional: MiDietista.
Objetivo: App de control nutricional basada en bloques de macronutrientes por comida (sin obligar al usuario a pesar ni registrar ingredientes exactos) + check-in bisemanal de medidas corporales + recomendación de micro-rutinas de 20 min + asistente contextual con la API de Gemini.
Enfoque de arquitectura: Local-first para el MVP (persistencia en el dispositivo) con una capa de servicio desacoplada para las llamadas a la API de Gemini (idealmente a través de un proxy/backend propio en el futuro para no exponer la API Key en producción).
Comidas diarias fijas (5): Desayuno, Almuerzo, Comida, Merienda, Cena.

2. Modelo de Datos

UserProfile
├── id: UUID
├── name: String
├── birthDate: Date (para calcular edad)
├── sex: Enum (Male, Female)
├── heightCm: Double
├── goal: Enum (LoseWeight, Maintain, GainMuscle)
├── activityLevel: Enum (Sedentary, Light, Moderate, Active)
├── trainingDaysPerWeek: Int (0..7)
├── trainingDaysList: [Int] (ej. [1, 3, 5] para L, X, V)
├── allergiesAndRestrictions: [String] (ej. ["lactosa", "frutos secos"])
└── createdAt: Date

BodyCheckIn (Registro inicial + cada 14 días)
├── id: UUID
├── date: Date
├── weightKg: Double
├── waistCm: Double
├── chestCm: Double?
├── neckCm: Double? (Necesario para fórmula de % grasa US Navy)
├── hipCm: Double? (Necesario en mujeres para fórmula US Navy)
├── quadsCm: Double?
├── bicepsCm: Double?
├── calculatedBodyFatPct: Double?
└── calculatedDailyCalories: Int (Foto de las kcal calculadas en ese periodo)

DailyPlan (Generado para hoy)
├── id: UUID
├── date: Date
├── isTrainingDay: Bool
├── targetCalories: Int
├── targetProteinG: Int
├── targetCarbsG: Int
├── targetFatsG: Int
├── workoutCompleted: Bool
└── meals: [MealBlock] (Relación 1:5)

MealBlock
├── id: UUID
├── type: Enum (Breakfast, MidMorningSnack, Lunch, AfternoonSnack, Dinner)
├── targetProteinG: Int
├── targetCarbsG: Int
├── targetFatsG: Int
├── targetVeggiesG: Int (Estimación visual/porciones)
├── isCompleted: Bool
└── lastSuggestedRecipeJSON: String? (Caché de la última idea generada por Gemini)

HomeWorkout (Catálogo estático + dinámico)
├── id: UUID
├── title: String (ej. "Core y Movilidad Express")
├── durationMinutes: Int (default: 20)
├── focus: Enum (FullBody, CardioSoft, Core, Mobility)
└── exercises: [String] (ej. ["45s Sentadillas", "30s Plancha"...])

3. Reglas de Negocio

El agente no debe usar Gemini para hacer matemáticas. Todo esto debe ir en una clase pura NutritionCalculator:

Tasa Metabólica Basal (Mifflin-St Jeor):

Hombres: (10 * peso) + (6.25 * alturaCm) - (5 * edad) + 5

Mujeres: (10 * peso) + (6.25 * alturaCm) - (5 * edad) - 161

Factor de Actividad (TDEE Base):

Sedentary: 1.2 | Light (1-3 días): 1.375 | Moderate (3-5 días): 1.55 | Active: 1.725

Ajuste por Objetivo:

LoseWeight: TDEE * 0.80 (déficit ~20%, con un suelo de seguridad mínimo de 1200 kcal en mujeres y 1500 kcal en hombres).

Maintain: TDEE

GainMuscle: TDEE * 1.12 (superávit ~12%).

Ciclado por día de entrenamiento (Opcional pero recomendado):

Día de descanso: calorías base.

Día de deporte: sumar ~250 kcal extra (asignadas a carbohidratos).

Distribución de Macros (en gramos):

Proteína: pesoKg * 1.8 a 2.0 (1g = 4 kcal).

Grasas: 25% de las calorías totales (1g = 9 kcal).

Carbohidratos: El resto de calorías disponibles dividido entre 4.

Reparto por comidas (Porcentajes de referencia):

Desayuno: 20% | Almuerzo: 10% | Comida: 35% | Merienda: 10% | Cena: 25%.

Nota: Las comidas principales (Comida y Cena) deben priorizar un suelo mínimo de proteína (ej. ~30g).

Algoritmo de Check-in (Cada 14 días):

Comparar el último BodyCheckIn con el actual.

Si el objetivo es LoseWeight y ni el peso ni la cintura bajaron en 14 días, reducir el objetivo diario en -100 kcal.

Si el objetivo es GainMuscle y el peso no subió, aumentar +100 kcal.

4. Arquitectura de Pantallas

Onboarding Flow (Solo primera vez):

Paso 1: Datos básicos (edad, sexo, altura, peso).

Paso 2: Medidas iniciales (cintura obligatoria; resto opcionales).

Paso 3: Objetivo + Días de deporte + Alergias.

Paso 4: Resumen con las kcal y macros calculados + Disclaimer legal (app orientativa, no sustituye a un profesional).

Tab 1: Hoy (Dashboard):

Cabecera con el progreso calórico del día y un toggle rápido: "¿Hoy entrenas?" (recalcula los hidratos al instante).

Lista de 5 tarjetas (MealBlock). Cada tarjeta muestra:

Objetivo en gramos (ej. P: 30g | C: 45g | G: 10g).

Checkbox para marcar como "Comida realizada".

Botón "Sugerir idea" (abre un bottom sheet con la respuesta JSON de Gemini).

Tarjeta inferior: "Tu movimiento de hoy (20 min)" con una micro-rutina y botón de completar.

Tab 2: Evolución (Check-in):

Indicador de días restantes para el próximo check-in (ej. "Faltan 5 días").

Botón para registrar nuevas medidas y peso cuando cumpla 14 días.

Gráfica sencilla de evolución de peso y cintura.

Tab 3: Asistente Gemini (Chat):

Interfaz de chat simple.

En cada mensaje, la app inyecta de forma transparente el contexto del usuario para que las respuestas sean hiperpersonalizadas.

5. Integración con la API de Gemini

Para ahorrar tokens y evitar parseos fallidos, usa el modelo gemini-2.5-flash (o flash-lite) y exige respuestas en JSON estructurado para el generador de comidas.

A. Prompt: Sugerencia de Comida (Structured Output)
System Instruction:

Eres un nutricionista práctico. Genera UNA única idea de plato sencilla, realista y casera que se ajuste a los macronutrientes indicados. Respeta estrictamente las alergias. Responde únicamente con un objeto JSON válido siguiendo el esquema proporcionado, sin texto adicional.

User Prompt (dinámico):

Comida: {mealType}. Objetivo: {protein}g proteína, {carbs}g hidratos, {fats}g grasas, ~{veggies}g verdura. Alergias/Restricciones: {allergies}.

Esquema JSON esperado:

{
  "title": "Nombre corto del plato",
  "prepTimeMinutes": 15,
  "ingredients": [
    { "name": "Pechuga de pollo", "amount": "150g" },
    { "name": "Arroz basmati en crudo", "amount": "60g" }
  ],
  "steps": [
    "Paso 1 breve",
    "Paso 2 breve"
  ],
  "estimatedMacros": { "protein": 31, "carbs": 46, "fats": 9 }
}

B. Prompt: Asistente de Dudas (Chat)
System Instruction (con inyección de contexto):

Eres el asistente nutricional de la app. Sé conciso, práctico y directo. Contexto actual del usuario: {sex}, {age} años, {weight}kg, objetivo: {goal}. Hoy es día de {trainingDay/restDay}. Calorías objetivo de hoy: {targetCalories} kcal. Restricciones: {allergies}. Comidas ya marcadas como completadas hoy: {completedMeals}. Responde a su duda basándote en estos datos.

