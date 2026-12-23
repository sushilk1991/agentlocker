import { canonical, open, sha } from './security';
import { assert, Context, Row } from './types';

// Kept apart from action-records.ts, whose SQL is built while modules load.
// Submission code imports this through notifications.ts.
export async function actionInput(c: Context,a: Row) {
 assert(a.input_cipher&&a.input_nonce&&a.key_version,'action_input_expired',410);
 const input=JSON.parse(await open(c.env,'action.input',a.id,1,a.input_cipher,a.input_nonce,a.key_version));
 assert(await sha(canonical({input,config_version:a.config_version,agent_id:a.agent_id,token_id:a.token_id}))===a.digest,'action_integrity_error',503);
 assert(input.operation===a.operation && (input.path??input.target)===a.target,'action_integrity_error',503);
 return input;
}
