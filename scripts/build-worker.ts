// Bundle and start the actual entry point with Wrangler's local bindings.
// A build never needs an account, a deployment command or remote resources.
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { unstable_getMiniflareWorkerOptions, unstable_readConfig } from 'wrangler';

const config = unstable_readConfig({config: 'wrangler.jsonc'});
if (!config.main || !config.assets?.directory) throw new Error('Worker entry point or web assets missing');
const {workerOptions} = unstable_getMiniflareWorkerOptions(config);
const scriptPath = 'dist/index.js';
await build({entryPoints:[config.main], bundle:true, format:'esm', platform:'browser', outfile:scriptPath, logLevel:'info'});
const local = new Miniflare({...workerOptions, modules:true, scriptPath, cf:false});
try {
 const response = await local.dispatchFetch('https://locker.example.com/healthz');
 if (!response.ok || await response.text() !== 'ok') throw new Error('Worker health check failed');
 await local.getD1Database('DB');
 await local.getR2Bucket('FILES');
} finally {
 await local.dispose();
}
