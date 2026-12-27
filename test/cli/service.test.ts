import { describe, expect, it } from "vitest";
import { main } from "../../src/cli/main.ts";
import type { ServiceController } from "../../src/host/port.ts";
import { fakeClock } from "../support/clock.ts";
import { emptyDir } from "../support/home.ts";
import { fakeUnits } from "../support/updates.ts";

/** Runs `bumbo service <words>` on a service whose calls are noted, and are made as `given` says. */
function service(words: string[], given: Partial<ServiceController> = {}) {
  const asked: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const clock = fakeClock("2026-12-18T00:00:00Z");
  const made = { ...fakeUnits().service, ...given };
  const code = main(["service", ...words], {
    root: emptyDir(),
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    clock,
    service: new Proxy(made, {
      get(target, name: keyof ServiceController) {
        asked.push(name);
        return target[name];
      },
    }),
  });
  return { code, asked, out, err, clock };
}

describe("bumbo service", () => {
  it.each([
    ["start", "Bumbo is started."],
    ["stop", "Bumbo is stopped."],
    ["restart", "Bumbo is restarted."],
  ])("%ss the service, and says so", async (word, said) => {
    const { code, asked, out, err } = service([word]);

    expect(await code).toBe(0);
    expect(asked).toEqual([word]);
    expect(out).toEqual([said]);
    expect(err).toEqual([]);
  });

  it.each([
    ["runs", true, "Bumbo is running.", 0],
    ["is stopped", false, "Bumbo is stopped.", 1],
  ])("says by its words and its status that the service %s", async (_, active, said, status) => {
    const { code, asked, out, err } = service(["status"], { active: async () => active });

    expect(await code).toBe(status);
    expect(asked).toEqual(["active"]);
    expect(out).toEqual([said]);
    expect(err).toEqual([]);
  });

  it.each([
    ["start", "start"],
    ["stop", "stop"],
    ["restart", "restart"],
    ["status", "active"],
  ])(
    "says what failed when the service manager refuses its %s, and exits 1",
    async (word, call) => {
      const { code, out, err } = service([word], {
        [call]: async () => {
          throw new Error("the made-up manager exited 5: no such unit");
        },
      });

      expect(await code).toBe(1);
      expect(out).toEqual([]);
      expect(err).toEqual(["the made-up manager exited 5: no such unit"]);
    },
  );

  it.each([
    ["start", "start", "the start of the service took longer than 2 minutes"],
    ["stop", "stop", "the stop of the service took longer than 2 minutes"],
    ["restart", "restart", "the restart of the service took longer than 2 minutes"],
    ["status", "active", "the look at the service took longer than 2 minutes"],
  ])(
    "gives its %s two minutes, after which it is stopped and has failed",
    async (word, call, said) => {
      let stopped = false;
      const { code, out, err, clock } = service([word], {
        [call]: (signal: AbortSignal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => {
              stopped = true;
              reject(signal.reason);
            });
          }),
      });

      await clock.advance(119_999);
      expect(stopped).toBe(false);
      await clock.advance(1);

      expect(await code).toBe(1);
      expect(stopped).toBe(true);
      expect(out).toEqual([]);
      expect(err).toEqual([said]);
    },
  );

  it.each([[[]], [["reload"]], [["kill"]], [["active"]], [["start", "now"]]])(
    "prints the usage for the words %j, and asks nothing",
    async (words) => {
      const { code, asked, out, err } = service(words);

      expect(await code).toBe(2);
      expect(asked).toEqual([]);
      expect(out).toEqual([]);
      expect(err.join("\n")).toMatch(/^Usage:\n/);
    },
  );
});
