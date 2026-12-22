// Daniel at the fake door: what they press and type, and what they are answered.
import type { FakeDoor, Raised } from "../../src/door/fake.ts";
import { freshHome } from "./home.ts";

export const DANIEL = "100000000000000001";

/** A new home that knows who Daniel is. */
export const home = () => freshHome({ danielUserId: DANIEL });

/** What an event's answer was used for, each with its first argument. */
export const said = ({ uses }: Raised) => uses.map(({ name, args }) => [name, args[0]]);

/** The answer to a change: an ephemeral defer, then the receipt. */
export const receipt = (...lines: string[]) => [
  ["defer", { ephemeral: true }],
  ["followUp", lines.join("\n")],
];

export const press = (door: FakeDoor, customId: string) =>
  door.raise({ kind: "button", userId: DANIEL, customId });

export const pick = (door: FakeDoor, customId: string, ...values: string[]) =>
  door.raise({ kind: "select", userId: DANIEL, customId, values });

export const submit = (door: FakeDoor, customId: string, fields: Record<string, string>) =>
  door.raise({ kind: "modal", userId: DANIEL, customId, fields });

/** `/name subcommand` with its options. */
export const command = (
  door: FakeDoor,
  name: string,
  subcommand: string,
  options: Record<string, string | number> = {},
) => door.raise({ kind: "command", userId: DANIEL, name, subcommand, options });
