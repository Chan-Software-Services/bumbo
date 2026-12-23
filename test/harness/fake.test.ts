import { fakeHarness, type Script } from "../../src/harness/fake.ts";
import { harnessContract } from "../contract/harness.ts";

harnessContract("the fake", () => {
  const harness = fakeHarness();
  return {
    harness,
    script: (...turns) => {
      harness.script(
        ...turns.map(
          ({ calls = [], reply }): Script =>
            async ({ call }) => {
              for (const { tool, args } of calls) await call(tool, args);
              return reply ?? new Promise<never>(() => {});
            },
        ),
      );
    },
  };
});
