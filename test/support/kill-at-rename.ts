// Loaded with `--import`: the process is killed where a rename would have happened.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

fs.renameSync = () => {
  process.kill(process.pid, "SIGKILL");
};
syncBuiltinESMExports();
