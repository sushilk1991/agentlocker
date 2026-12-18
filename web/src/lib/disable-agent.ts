import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Agent, OwnerApi } from './api';
import { visibleText } from './review';

export async function disableAgent(api: OwnerApi, client: QueryClient, agent: Agent) {
 const {id}=agent, name=visibleText(agent.name);
 await api.setAgentStatus(id, 'disabled');
 if (!api.active) return;
 await client.invalidateQueries({queryKey:['agents']});
 void client.invalidateQueries({queryKey:['overview']});
 if (!api.active) return;
 toast(name + ' is off. Its next request will be refused.', {duration:5000, action:{label:'Undo', onClick: async () => {
  if (!api.active) return;
  try {
   // Do not undo a later disable or enable a different set of grants.
   await api.setAgentStatus(id, 'enabled', agent.version + 1);
   if (api.active) toast.success(name + ' is on. Cancelled requests stay cancelled.');
  } catch (error) {if (api.active) toast.error(visibleText(error instanceof Error ? error.message : 'Could not undo.'));}
  if (api.active) void client.invalidateQueries({queryKey:['agents']});
 }}});
}
