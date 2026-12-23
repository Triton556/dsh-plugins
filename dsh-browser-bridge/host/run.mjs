// Entry point named in the launcher. A separate file, so starting the host never
// depends on comparing paths, which fails behind a symlink.
import { main } from './native-host.mjs';

await main();
