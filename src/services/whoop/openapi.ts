/**
 * What an assistant is given to learn the API from: public, since it names
 * fields and holds no data. test/whoop/api.spec.ts holds its paths to the
 * routes and its day to what `days.ts` composes.
 */

const day = (description: string) => ({ type: "string", format: "date", description });
const number = (description: string) => ({ type: ["number", "null"], description });
const time = { type: ["string", "null"], format: "date-time", description: "UTC" };
const object = (description: string, properties: object, nullable = false) => ({
  type: nullable ? ["object", "null"] : "object",
  description,
  properties,
});

const RANGE = [
  {
    name: "start",
    in: "query",
    schema: day("First day, included. Defaults to 30 days ending on `end`; at most 366 days."),
  },
  { name: "end", in: "query", schema: day("Last day, included. Defaults to today.") },
];

const list = (
  operationId: string,
  summary: string,
  items: object,
  parameters: object[] = RANGE
) => ({
  get: {
    operationId,
    summary,
    parameters,
    responses: {
      200: {
        description: "Newest first",
        content: {
          "application/json": {
            schema: { type: "object", properties: { records: { type: "array", items } } },
          },
        },
      },
      400: { description: "The range is not valid; `error` says why" },
      401: { description: "The key is missing or wrong" },
    },
  },
});

const whoopRecord = (name: string) => ({
  type: "object",
  description: `WHOOP's own ${name} record (developer.whoop.com/api) with the \`day\` it belongs to. Durations are in milliseconds, times in UTC.`,
  properties: { day: day("Asia/Shanghai") },
});

const DAY = object("One day", {
  day: day("Asia/Shanghai; the day its owner woke up on"),
  recovery: object(
    "Null until the night's sleep has been scored",
    {
      score: number("0 to 100. WHOOP calls 67 and up green, 34 to 66 yellow, below that red"),
      hrvMs: number("Heart rate variability (RMSSD), ms"),
      restingHeartRate: number("bpm"),
      spo2: number("Blood oxygen, %"),
      skinTempC: number("Skin temperature, °C"),
      calibrating: { type: "boolean", description: "WHOOP is still learning the baseline" },
    },
    true
  ),
  sleep: object(
    "The main sleep the day began with",
    {
      start: time,
      end: time,
      asleepMinutes: number("Light, deep and REM together"),
      lightMinutes: number("Light sleep"),
      deepMinutes: number("Slow wave sleep"),
      remMinutes: number("REM sleep"),
      awakeMinutes: number("Awake in bed"),
      inBedMinutes: number("Time in bed"),
      neededMinutes: number("Sleep WHOOP says was needed"),
      performance: number(
        "WHOOP's own sleep score, %: hours against need, consistency, efficiency and sleep stress. Not asleep over needed"
      ),
      consistency: number("How regular the bed and wake times are, %"),
      efficiency: number("Asleep over in bed, %"),
      respiratoryRate: number("Breaths per minute"),
      disturbances: number("Times woken"),
    },
    true
  ),
  napMinutes: { type: "integer", description: "Asleep in naps, on top of `sleep`" },
  strain: object("The whole day's load", {
    score: number("0 to 21, logarithmic"),
    kilojoules: number("Energy spent"),
    averageHeartRate: number("bpm"),
    maxHeartRate: number("bpm"),
    steps: number("Steps"),
    ongoing: { type: "boolean", description: "The day is not over, so these still grow" },
  }),
  workouts: {
    type: "array",
    items: object("A workout", {
      sport: { type: ["string", "null"] },
      start: time,
      end: time,
      strain: number("0 to 21"),
      kilojoules: number("Energy spent"),
      averageHeartRate: number("bpm"),
      maxHeartRate: number("bpm"),
      distanceMeters: number("Null when not tracked"),
    }),
  },
});

export const OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "lkw123's health data",
    version: "1",
    description:
      "One person's WHOOP data, read-only, at most half an hour old. Start with /whoop/api/days, which joins recovery, sleep, strain and workouts by day; the other paths return WHOOP's full records. Send the key as `Authorization: Bearer <key>`.",
  },
  servers: [{ url: "https://api.lkwplus.com" }],
  security: [{ key: [] }],
  components: { securitySchemes: { key: { type: "http", scheme: "bearer" } } },
  paths: {
    "/whoop/api/days": list("listDays", "Recovery, sleep, strain and workouts by day", DAY),
    "/whoop/api/cycles": list("listCycles", "Full physiological cycles", whoopRecord("cycle")),
    "/whoop/api/recoveries": list("listRecoveries", "Full recoveries", whoopRecord("recovery")),
    "/whoop/api/sleeps": list("listSleeps", "Full sleeps, naps included", whoopRecord("sleep")),
    "/whoop/api/workouts": list(
      "listWorkouts",
      "Full workouts, with heart rate zones",
      whoopRecord("workout")
    ),
    "/whoop/api/body": list(
      "listBodyMeasurements",
      "Height, weight and maximum heart rate, one entry per day they changed",
      whoopRecord("body measurement"),
      []
    ),
  },
};
