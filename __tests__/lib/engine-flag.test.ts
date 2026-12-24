import {
  rustEngineKillSwitchOn,
  shouldEnqueueRustEngine,
} from "@/lib/engine-flag";

describe("engine flag", () => {
  it("keeps the Node path when the workflow flag is off", () => {
    expect(shouldEnqueueRustEngine({ engine: "node" }, {})).toBe(false);
    expect(shouldEnqueueRustEngine({}, {})).toBe(false);
  });

  it("enqueues only when the workflow is flagged rust", () => {
    expect(shouldEnqueueRustEngine({ engine: "rust" }, {})).toBe(true);
  });

  it("honors the global kill switch", () => {
    expect(rustEngineKillSwitchOn({ ZF_ENGINE_KILL_SWITCH: "1" })).toBe(true);
    expect(
      shouldEnqueueRustEngine(
        { engine: "rust" },
        { ZF_ENGINE_KILL_SWITCH: "true" },
      ),
    ).toBe(false);
  });
});
