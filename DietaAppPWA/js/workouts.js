import { HomeWorkout, WorkoutFocus } from "./models.js";

export const HOME_WORKOUTS = Object.freeze([
  new HomeWorkout({
    title: "Full Body Exprés",
    durationMinutes: 20,
    focus: WorkoutFocus.FULL_BODY,
    exercises: [
      "45s Sentadillas al aire",
      "30s Flexiones (rodillas si lo necesitas)",
      "45s Zancadas alternas",
      "30s Plancha frontal",
      "45s Jumping jacks suaves (3 rondas)",
    ],
  }),
  new HomeWorkout({
    title: "Core y Estabilidad",
    durationMinutes: 20,
    focus: WorkoutFocus.CORE,
    exercises: [
      "40s Dead bug alterno",
      "30s Plancha lateral derecha",
      "30s Plancha lateral izquierda",
      "45s Puente de glúteo",
      "40s Bird-dog controlado (3 rondas)",
    ],
  }),
  new HomeWorkout({
    title: "Cardio Suave en Casa",
    durationMinutes: 20,
    focus: WorkoutFocus.CARDIO_SOFT,
    exercises: [
      "60s Marcha activa elevando rodillas",
      "45s Paso lateral con braceo",
      "45s Sentadilla + elevación de talones",
      "45s Escaladores lentos",
      "60s Recuperación activa caminando (3 rondas)",
    ],
  }),
  new HomeWorkout({
    title: "Movilidad y Descarga",
    durationMinutes: 20,
    focus: WorkoutFocus.MOBILITY,
    exercises: [
      "60s Gato-vaca lento",
      "45s Estiramiento de flexores de cadera (por lado)",
      "45s Rotaciones torácicas en cuadrupedia",
      "60s Postura del niño con respiración profunda",
      "60s Estiramiento de isquios sentado (2 rondas)",
    ],
  }),
]);

export function getWorkoutForDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const dayOfYear = Math.floor(
    (d - new Date(d.getFullYear(), 0, 0)) / (1000 * 60 * 60 * 24)
  );
  return HOME_WORKOUTS[dayOfYear % HOME_WORKOUTS.length];
}
