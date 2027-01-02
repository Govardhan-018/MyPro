import {createApi} from '@mypro/shared';
import {client,observedFetch} from './client';
import {offlineOwner} from './offlineStore';
/** Every token acquisition, retry and resulting request stays bound to the
 * account that opened a private vault. Never borrow a newly signed-in token. */
export function apiForOwner(owner:string){
 const check=()=>{if(offlineOwner()!==owner)throw new Error('Account changed');};
 return createApi(client.env,{
  async getAccessToken(){check();const token=await client.auth.getAccessToken();check();if((await client.auth.getSession())?.user.id!==owner)throw new Error('Account changed');check();return token;},
  async handleUnauthorized(token){check();const renewed=await client.auth.handleUnauthorized(token);check();if((await client.auth.getSession())?.user.id!==owner)throw new Error('Account changed');check();return renewed;},
  async getSession(){check();const session=await client.auth.getSession();check();return session?.user.id===owner?session:null;},
 },observedFetch).api;
}
