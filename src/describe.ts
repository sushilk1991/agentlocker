/** The same short wording is used in notifications, on the phone page and on Home. */
export function describe(a: Record<string, any>, input: any) {
 const request = input.request;
 if (a.operation==='proxy.request') return {title:'Send this request?',ask:'send a request',subject:`${request.method} ${request.hostname} with key ${input.secret}`};
 if (a.operation==='file.write') return input.expected_revision ? {title:'Replace this file?',ask:'replace a file',subject:a.target} : {title:'Create this file?',ask:'create a file',subject:a.target};
 if (a.operation==='file.delete') return {title:'Delete this file?',ask:'delete a file',subject:a.target};
 if (a.operation==='file.read') return {title:'Let the agent read this file?',ask:'read a file',subject:a.target};
 if (a.operation==='files.list') return input.parameters?.q===undefined ? {title:'Let the agent list this folder?',ask:'list a folder',subject:a.target} : {title:'Let the agent search this folder?',ask:'search a folder',subject:a.target};
 if (a.operation==='secrets.list') return {title:'Let the agent list its keys?',ask:'list its keys',subject:'Key names and hosts only'};
 return {title:'Approve this action?',ask:a.operation.replaceAll('.',' '),subject:a.target};
}
