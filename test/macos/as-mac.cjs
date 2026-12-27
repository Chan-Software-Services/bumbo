// Loaded before every program of the Node that the install puts in: it says that it runs on a Mac
// with Apple's processor. What a program starts by `process.execPath` goes through the wrapper again.
const { dirname, join } = require("node:path");

Object.defineProperty(process, "platform", { value: "darwin" });
Object.defineProperty(process, "arch", { value: "arm64" });
if (process.env.BUMBO_STAND_IN_NODE) {
  process.execPath = join(dirname(process.env.BUMBO_STAND_IN_NODE), "node");
  delete process.env.BUMBO_STAND_IN_NODE;
}
