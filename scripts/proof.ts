/** npm run proof [-- --out <dir>] [--samples <n>] [--privacy-pools]: same as `kovo proof`. */
import { main } from "../src/cli/index.js";

process.exitCode = await main(["proof", ...process.argv.slice(2)]);
