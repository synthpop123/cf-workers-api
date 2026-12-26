/** A day, joined from its cycle, recovery, sleep and workouts. */

import { shiftDays } from "../../lib/http";
import { isNumber, isRecord, textOrNull } from "../../lib/narrow";
import type { Json } from "./client";

const num = (value: unknown): number | null => (isNumber(value) ? value : null);
const object = (value: unknown): Json => (isRecord(value) ? value : {});
const minutes = (ms: unknown): number | null => (isNumber(ms) ? Math.round(ms / 60_000) : null);

/** The sum, or null when any part is unknown. */
const total = (...parts: (number | null)[]): number | null =>
  parts.reduce((sum, part) => (sum === null || part === null ? null : sum + part), 0);

function recoveryOf(record: Json) {
  const score = object(record.score);
  return {
    score: num(score.recovery_score),
    hrvMs: num(score.hrv_rmssd_milli),
    restingHeartRate: num(score.resting_heart_rate),
    spo2: num(score.spo2_percentage),
    skinTempC: num(score.skin_temp_celsius),
    calibrating: score.user_calibrating === true,
  };
}

function sleepOf(record: Json) {
  const score = object(record.score);
  const stages = object(score.stage_summary);
  const needed = object(score.sleep_needed);
  const light = minutes(stages.total_light_sleep_time_milli);
  const deep = minutes(stages.total_slow_wave_sleep_time_milli);
  const rem = minutes(stages.total_rem_sleep_time_milli);
  return {
    start: textOrNull(record.start),
    end: textOrNull(record.end),
    asleepMinutes: total(light, deep, rem),
    lightMinutes: light,
    deepMinutes: deep,
    remMinutes: rem,
    awakeMinutes: minutes(stages.total_awake_time_milli),
    inBedMinutes: minutes(stages.total_in_bed_time_milli),
    neededMinutes: total(
      minutes(needed.baseline_milli),
      minutes(needed.need_from_sleep_debt_milli),
      minutes(needed.need_from_recent_strain_milli),
      minutes(needed.need_from_recent_nap_milli)
    ),
    performance: num(score.sleep_performance_percentage),
    consistency: num(score.sleep_consistency_percentage),
    efficiency: num(score.sleep_efficiency_percentage),
    respiratoryRate: num(score.respiratory_rate),
    disturbances: num(stages.disturbance_count),
  };
}

function strainOf(cycle: Json) {
  const score = object(cycle.score);
  return {
    score: num(score.strain),
    kilojoules: num(score.kilojoule),
    averageHeartRate: num(score.average_heart_rate),
    maxHeartRate: num(score.max_heart_rate),
    steps: num(cycle.step_count),
    /** Still being lived: WHOOP closes a cycle at the next sleep. */
    ongoing: !textOrNull(cycle.end),
  };
}

function workoutOf(record: Json) {
  const score = object(record.score);
  return {
    sport: textOrNull(record.sport_name),
    start: textOrNull(record.start),
    end: textOrNull(record.end),
    strain: num(score.strain),
    kilojoules: num(score.kilojoule),
    averageHeartRate: num(score.average_heart_rate),
    maxHeartRate: num(score.max_heart_rate),
    distanceMeters: num(score.distance_meter),
  };
}

export interface Day {
  day: string;
  recovery: ReturnType<typeof recoveryOf> | null;
  sleep: ReturnType<typeof sleepOf> | null;
  /** Asleep in naps, on top of `sleep`. */
  napMinutes: number;
  strain: ReturnType<typeof strainOf>;
  workouts: ReturnType<typeof workoutOf>[];
}

const parse = (raw: string): Json => JSON.parse(raw);
const at = (value: unknown) => Date.parse(String(value));

/** The days from `start` to `end`, both included, newest first. A day
 *  without a cycle (the strap was off) is absent. */
export async function readDays(db: D1Database, start: string, end: string): Promise<Day[]> {
  const [days, naps, workouts] = await db.batch<Record<string, string>>([
    db
      .prepare(
        `SELECT d.day, c.raw AS cycle, r.raw AS recovery, s.raw AS sleep
         FROM days d
         JOIN cycles c ON c.id = d.cycle_id
         LEFT JOIN recoveries r ON r.cycle_id = d.cycle_id
         LEFT JOIN sleeps s ON s.id = d.sleep_id
         WHERE d.day BETWEEN ? AND ?
         ORDER BY c.start DESC`
      )
      .bind(start, end),
    db
      .prepare(
        `SELECT raw FROM sleeps
         WHERE nap AND cycle_id IN (SELECT cycle_id FROM days WHERE day BETWEEN ? AND ?)`
      )
      .bind(start, end),
    // A cycle runs past midnight at both ends, so a day more either side.
    db
      .prepare("SELECT raw FROM workouts WHERE start >= ? AND start < ? ORDER BY start")
      .bind(shiftDays(start, -2), shiftDays(end, 3)),
  ]);
  const napped = naps.results.map(({ raw }) => parse(raw));
  const trained = workouts.results.map(({ raw }) => parse(raw));
  return days.results.map((row) => {
    const cycle = parse(row.cycle);
    const from = at(cycle.start);
    const to = textOrNull(cycle.end) ? at(cycle.end) : Number.POSITIVE_INFINITY;
    return {
      day: row.day,
      recovery: row.recovery ? recoveryOf(parse(row.recovery)) : null,
      sleep: row.sleep ? sleepOf(parse(row.sleep)) : null,
      napMinutes: napped
        .filter((nap) => nap.cycle_id === cycle.id)
        .reduce((sum, nap) => sum + (sleepOf(nap).asleepMinutes ?? 0), 0),
      strain: strainOf(cycle),
      workouts: trained
        .filter(({ start }) => at(start) >= from && at(start) < to)
        .map((workout) => workoutOf(workout)),
    };
  });
}
