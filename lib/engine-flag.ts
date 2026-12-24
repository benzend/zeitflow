/**
 * Per-workflow Rust engine flag. Production stays on the Node path unless
 * `workflows.engine = 'rust'` and the kill switch is off.
 */

export function rustEngineKillSwitchOn(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const value = env.ZF_ENGINE_KILL_SWITCH;
  return value === "1" || value === "true";
}

export function shouldEnqueueRustEngine(
  workflow: { engine?: string | null },
  env: NodeJS.Dict<string> = process.env,
): boolean {
  if (rustEngineKillSwitchOn(env)) {
    return false;
  }
  return workflow.engine === "rust";
}
