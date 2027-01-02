import { checkRelease } from "./release.mjs";
const [version, commit, upstreamVersion] = process.argv.slice(2);
checkRelease(".", process.env.Z3_SERVER_PUBLIC_KEY, version, commit, upstreamVersion);
