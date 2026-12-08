import { createClient } from '@supabase/supabase-js';
const $ = s => document.querySelector(s);
const status = $('#checkout-status');
const key = 'perfi-sandbox-order';
let client, session, busy = false;
async function api(route, body) {
 const r = await fetch('/api/'+route,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},body:JSON.stringify(body)});
 const data = await r.json(); if(!r.ok) throw new Error(data.error || 'Checkout failed'); return data;
}
function render(){ $('#checkout-form').hidden=!!session; $('#checkout-actions').hidden=!session; $('#checkout-recover').hidden=!sessionStorage.getItem(key); }
async function run(fn){ if(busy)return; busy=true; try{await fn();}catch(e){status.textContent=e.message;}finally{busy=false;render();} }
async function recover(){ const orderId=sessionStorage.getItem(key); if(!orderId)throw new Error('No saved order.'); const result=await api('paypal/capture',{orderId}); if(result.status!=='completed')throw new Error('Payment not completed.'); sessionStorage.removeItem(key); status.textContent='Sandbox payment verified: '+result.plan+'. Production access is unchanged.'; history.replaceState(null,'',location.pathname); }
async function init(){ const config=await fetch('/api/config',{cache:'no-store'}).then(r=>r.json()); if(!config.paypalConfigured||!config.configured)return;
 client=createClient(config.supabaseUrl,config.supabaseAnonKey,{auth:{flowType:'pkce',persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
 $('#sandbox-checkout').hidden=false; session=(await client.auth.getSession()).data.session; render();
 client.auth.onAuthStateChange((_event,s)=>{session=s;render();});
 const params=new URLSearchParams(location.search); if(params.get('payment')==='return'&&session&&params.get('token')===sessionStorage.getItem(key))await run(recover);
 if(params.get('payment')==='cancel')status.textContent='Checkout cancelled. No access granted.';
 $('#checkout-form').addEventListener('submit',e=>{e.preventDefault();void run(async()=>{const {data,error}=await client.auth.signInWithPassword({email:$('#checkout-email').value,password:$('#checkout-password').value});if(error)throw error;session=data.session;});});

 document.querySelectorAll('[data-plan]').forEach(b=>b.onclick=()=>run(async()=>{if(sessionStorage.getItem(key))throw new Error('Verify your previous order before creating another.');const data=await api('paypal/create',{plan:b.dataset.plan});const url=new URL(data.approvalUrl);if(url.protocol!=='https:'||url.hostname!=='www.sandbox.paypal.com')throw new Error('Invalid Sandbox approval URL');sessionStorage.setItem(key,data.orderId);location.assign(url.href);}));
 $('#checkout-recover').onclick=()=>run(recover); $('#checkout-logout').onclick=()=>run(async()=>{await client.auth.signOut();session=null;});
}
init().catch(e=>{status.textContent=e.message;});
