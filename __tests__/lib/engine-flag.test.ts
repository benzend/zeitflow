import {
  rustEngineKillSwitchOn,
  shouldEnqueueRustEngine,
} from "@/lib/engine-flag";

describe("engine flag", () => {
  it("keeps the Node path when the workflow flag is off", () => {
    const emptyEnv: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    expect(shouldEnqueueRustEngine({ engine: "node" }, emptyEnv)).toBe(false);
    expect(shouldEnqueueRustEngine({}, emptyEnv)).toBe(false);
  });

  it("enqueues only when the workflow is flagged rust", () => {
    const emptyEnv: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    expect(shouldEnqueueRustEngine({ engine: "rust" }, emptyEnv)).toBe(true);
  });

  it("honors the global kill switch", () => {
    const killSwitchOn: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      ZF_ENGINE_KILL_SWITCH: "1",
    };
    const killSwitchTrue: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      ZF_ENGINE_KILL_SWITCH: "true",
    };
    expect(rustEngineKillSwitchOn(killSwitchOn)).toBe(true);
    expect(shouldEnqueueRustEngine({ engine: "rust" }, killSwitchTrue)).toBe(
      false,
    );
  });
});
