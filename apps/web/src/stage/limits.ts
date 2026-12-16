/** Mirrors `STAGE_LIMITS` in @agora/contracts without importing zod into the bundle. */
export const STAGE_LIMITS_CLIENT = {
  actionsPerSecond: 10,
  actionsPerAttempt: 200,
} as const
