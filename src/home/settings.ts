import { IANAZone } from "luxon";
import { z } from "zod";

export const SETTINGS_PATH = "settings/bumbo.json";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "not a time, HH:MM");
/** An id of the door's, which looks further at its own: any door's may stand here. */
const doorId = z.string().regex(/^\S+$/, "not an id");

// Strict, so that a mistyped key stops the start instead of leaving its default in force.
const schema = z.strictObject({
  zone: z
    .string()
    .refine((zone) => IANAZone.isValidZone(zone), "not an IANA time zone")
    .default("Asia/Taipei"),
  briefTime: time.default("08:00"),
  quietHours: z.tuple([time, time]).default(["22:00", "08:00"]),
  pingsPerDay: z.int().nonnegative().default(3),
  /** To be set by the install. */
  danielUserId: doorId.optional(),
  /** This and the channels are what the door finds at its first start. */
  guildId: doorId.optional(),
  channels: z
    .strictObject({
      brief: doorId.optional(),
      needsYou: doorId.optional(),
      chat: doorId.optional(),
      activity: doorId.optional(),
    })
    .default({}),
  harness: z.enum(["opencode", "claude-code"]).default("opencode"),
  model: z
    .strictObject({
      opencode: z.string().min(1).default("claude-agent/sonnet"),
      "claude-code": z.string().min(1).default("sonnet"),
    })
    .prefault({}),
  maxModelSessions: z.int().positive().default(1),
  turnTimeoutSeconds: z.int().positive().default(180),
  releaseRepo: z.string().min(1).default("Chan-Software-Services/bumbo"),
});

export type Settings = z.output<typeof schema>;
export type SettingsInput = z.input<typeof schema>;

/** An invalid settings file; its message names the file, the key and the reason. */
export class SettingsError extends Error {
  constructor(reason: string) {
    super(`${SETTINGS_PATH}: ${reason}`);
    this.name = "SettingsError";
  }
}

export function checkSettings(value: unknown): Settings {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const reasons = result.error.issues.map((issue) =>
    issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
  );
  throw new SettingsError(reasons.join("; "));
}

export function parseSettings(content: string, overrides?: SettingsInput): Settings {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new SettingsError((error as Error).message);
  }
  // Only over an object: spread over anything else, the overrides would hide that it is not one.
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return checkSettings(value);
  }
  return checkSettings({ ...value, ...overrides });
}
