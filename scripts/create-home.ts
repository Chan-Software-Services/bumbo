import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHome } from "../src/home/home.ts";

// `node scripts/create-home.ts <home> <soul file> [<Daniel's Discord user id> <zone>]`, the
// install's: it makes the home, or leaves one that is already there as it is, and says which.
const [dir, soulFile, danielUserId, zone] = process.argv.slice(2);
if (!dir || !soulFile) {
  console.error("Usage: node scripts/create-home.ts <home> <soul file> [<user id> <zone>]");
  process.exit(2);
}
try {
  const written = createHome(resolve(dir), {
    soul: readFileSync(soulFile, "utf8"),
    settings: { ...(danielUserId && { danielUserId }), ...(zone && { zone }) },
  });
  console.log(written.length > 0 ? "written" : "already there");
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
