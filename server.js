require('dotenv').config();
const express=require('express'),axios=require('axios'),jwt=require('jsonwebtoken'),crypto=require('crypto');
const {createClient}=require('@supabase/supabase-js');
const E=process.env,sb=createClient(E.SUPABASE_URL,E.SUPABASE_SERVICE_KEY);
const app=express();app.use(express.json());app.use(express.static('public'));
const W=f=>(q,s)=>f(q,s).catch(e=>{console.error(e);s.status(500).json({error:e.message})});
const setting=async k=>(await sb.from('site_settings').select('value').eq('key',k).single()).data?.value;
const country=q=>(q.headers['x-vercel-ip-country']||q.headers['cf-ipcountry']||'KE').toUpperCase();
const pub=p=>p?sb.storage.from('previews').getPublicUrl(p).data.publicUrl:null;
const log=(action,detail)=>sb.from('audit_logs').insert({action,detail});
const shape=(v,r)=>({id:v.id,title:v.title,description:v.description,category:v.category,price_usd:v.price_usd,price_kes:Math.ceil(v.price_usd*r),duration:v.duration,featured:v.featured,created:v.created_at,thumb:pub(v.thumb_path),preview:pub(v.preview_path)});

// ---------- PUBLIC ----------
app.get('/api/config',W(async(q,s)=>{const c=country(q),{data,error}=await sb.from('site_settings').select('*');if(error)return s.status(500).json({error:error.message});
 const st=Object.fromEntries(data.map(x=>[x.key,x.value]));
 const en=(st.methods||'mpesa,card').split(',');delete st.methods;delete st.min_price;
 s.json({country:c,currency:c==='KE'?'KES':'USD',methods:en.filter(m=>m==='card'||c==='KE'),settings:st})}));
app.get('/api/videos',W(async(q,s)=>{const r=Number(await setting('usd_kes')||129);
 let x=sb.from('videos').select('*').eq('status','published').lte('publish_at',new Date().toISOString()).order('featured',{ascending:false}).order('created_at',{ascending:false});
 if(q.query.category)x=x.eq('category',q.query.category);if(q.query.q)x=x.ilike('title',`%${q.query.q}%`);
 const{data}=await x;s.json(data.map(v=>shape(v,r)))}));
app.post('/api/register-request',W(async(q,s)=>{await sb.from('registration_requests').insert({name:q.body.name,email:q.body.email});
 s.json({ok:true,message:'Request sent for admin approval.'})}));

// ---------- PAYMENTS ----------
const mbase=()=>E.MPESA_ENV==='live'?'https://api.safaricom.co.ke':'https://sandbox.safaricom.co.ke';
const mtoken=async()=>(await axios.get(mbase()+'/oauth/v1/generate?grant_type=client_credentials',{auth:{username:E.MPESA_KEY,password:E.MPESA_SECRET}})).data.access_token;
const ts=()=>new Date().toISOString().replace(/\D/g,'').slice(0,14);
const promo=async(c,usd)=>{if(!c)return{usd};const{data:p}=await sb.from('promos').select('*').eq('code',c.toUpperCase()).eq('active',true).maybeSingle();return p?{usd:Math.max(0.5,+(usd*(1-p.percent/100)).toFixed(2)),code:p.code}:{usd,bad:1}};
app.post('/api/checkout',W(async(q,s)=>{
 const{video_id,email,code}=q.body,method=q.body.method==='card'?'card':'mpesa';
 const en=(await setting('methods')||'mpesa,card').split(',');
 if(!en.includes(method)||(method==='mpesa'&&country(q)!=='KE'))return s.status(400).json({error:'Payment method unavailable'});
 let phone=String(q.body.phone||'').replace(/\D/g,'');
 if(method==='mpesa'){if(/^0[17]\d{8}$/.test(phone))phone='254'+phone.slice(1);if(!/^254[17]\d{8}$/.test(phone))return s.status(400).json({error:'Invalid M-Pesa number'})}
 else if(!/^\S+@\S+\.\S+$/.test(email||''))return s.status(400).json({error:'Enter a valid email for card payment'});
 const{data:v}=await sb.from('videos').select('*').eq('id',video_id).eq('status','published').single();
 if(!v)return s.status(404).json({error:'Video not found'});
 const pr=await promo(code,Number(v.price_usd));if(pr.bad)return s.status(400).json({error:'Invalid promo code'});
 const rate=Number(await setting('usd_kes')||129),card=method==='card',amt=card?pr.usd:Math.ceil(pr.usd*rate);
 const{data:o}=await sb.from('orders').insert({video_id,amount_usd:pr.usd,amount_local:amt,currency:card?'USD':'KES',phone:card?null:phone,email,method,promo:pr.code}).select().single();
 try{
  if(card){const[fn,...ln]=String(email.split('@')[0]).split(' ');const r=await axios.post(isb()+'/api/v1/checkout/',{public_key:E.INTASEND_PUBLISHABLE_KEY,amount:amt,currency:'USD',email,first_name:fn,last_name:ln.join(' ')||fn,host:E.BASE_URL,api_ref:o.id,redirect_url:`${E.BASE_URL}/?order=${o.id}`},{timeout:9000,validateStatus:()=>true});
   if(!r.data?.url){console.error('INTASEND',r.status,JSON.stringify(r.data).slice(0,300));throw new Error('intasend')}return s.json({order_id:o.id,url:r.data.url})}
  const t=ts(),pw=Buffer.from(E.MPESA_SHORTCODE+E.MPESA_PASSKEY+t).toString('base64');
  const r=await axios.post(mbase()+'/mpesa/stkpush/v1/processrequest',{BusinessShortCode:E.MPESA_SHORTCODE,Password:pw,Timestamp:t,TransactionType:'CustomerPayBillOnline',Amount:amt,PartyA:phone,PartyB:E.MPESA_SHORTCODE,PhoneNumber:phone,CallBackURL:`${E.BASE_URL}/api/mpesa/callback/${E.CALLBACK_SECRET}`,AccountReference:'VidPro',TransactionDesc:'Video unlock'},{headers:{Authorization:'Bearer '+await mtoken()}});
  await sb.from('orders').update({checkout_id:r.data.CheckoutRequestID}).eq('id',o.id);s.json({order_id:o.id})
 }catch(e){console.error(e.response?.data||e.message);await sb.from('orders').update({status:'failed',fail_reason:'provider_error'}).eq('id',o.id);s.status(502).json({error:'Could not start payment'})}}));
const isb=()=>E.INTASEND_ENV==='live'?'https://payment.intasend.com':'https://sandbox.intasend.com';
app.post('/api/intasend/webhook',W(async(q,s)=>{const b=q.body||{};if(!E.INTASEND_CHALLENGE||b.challenge!==E.INTASEND_CHALLENGE)return s.sendStatus(401);
 const{data:o}=await sb.from('orders').select('*').eq('id',b.api_ref).eq('method','card').maybeSingle();
 if(!o||o.status!=='pending')return s.json({ok:1});
 const set=u=>sb.from('orders').update(u).eq('id',o.id).eq('status','pending').select();
 if(b.state==='FAILED')await set({status:'failed',fail_reason:b.failed_reason||'card_failed'});
 else if(b.state==='COMPLETE'){ // confirm with IntaSend's own status API before unlocking
  const j=(await axios.post(isb()+'/api/v1/payment/status/',{invoice_id:b.invoice_id},{headers:{Authorization:'Bearer '+E.INTASEND_SECRET_KEY},timeout:9000})).data,inv=j.invoice||j;
  const ok=inv.state==='COMPLETE'&&(!inv.api_ref||inv.api_ref===o.id)&&+inv.value>=+o.amount_usd*0.9;
  const{data:up}=await set(ok?{status:'paid',receipt:String(b.invoice_id||'')}:{status:'failed',fail_reason:'mismatch'});
  if(ok&&up?.length)await sb.from('access_grants').insert({order_id:o.id,video_id:o.video_id,token:crypto.randomBytes(24).toString('hex')});
 }
 s.json({ok:1})}));
app.post('/api/hit',W(async(q,s)=>{await sb.from('hits').insert({country:country(q)});s.json({ok:1})}));
app.post('/api/copyright',W(async(q,s)=>{const{video_id,email,details}=q.body;await sb.from('copyright_claims').insert({video_id,email,details});s.json({ok:1})}));
app.post('/api/mpesa/callback/:secret',W(async(q,s)=>{
 if(q.params.secret!==E.CALLBACK_SECRET)return s.sendStatus(403);
 const cb=q.body?.Body?.stkCallback;s.json({ResultCode:0,ResultDesc:'ok'});if(!cb)return;
 const{data:o}=await sb.from('orders').select('*').eq('checkout_id',cb.CheckoutRequestID).eq('status','pending').maybeSingle();
 if(!o)return; // unknown or already processed (idempotent)
 if(cb.ResultCode===0){const items=cb.CallbackMetadata?.Item||[],g=n=>items.find(i=>i.Name===n)?.Value;
  if(Number(g('Amount'))<o.amount_local)return sb.from('orders').update({status:'failed',fail_reason:'amount_mismatch'}).eq('id',o.id);
  const{data:up}=await sb.from('orders').update({status:'paid',receipt:g('MpesaReceiptNumber')}).eq('id',o.id).eq('status','pending').select();
  if(up?.length)await sb.from('access_grants').insert({order_id:o.id,video_id:o.video_id,token:crypto.randomBytes(24).toString('hex')});
 }else await sb.from('orders').update({status:'failed',fail_reason:cb.ResultDesc}).eq('id',o.id)}));
app.get('/api/order/:id',W(async(q,s)=>{const{data:o}=await sb.from('orders').select('id,status,fail_reason,video_id').eq('id',q.params.id).single();
 if(!o)return s.sendStatus(404);let token=null;
 if(o.status==='paid')token=(await sb.from('access_grants').select('token').eq('order_id',o.id).single()).data?.token;
 s.json({status:o.status,reason:o.fail_reason,video_id:o.video_id,token})}));
app.get('/api/watch/:vid',W(async(q,s)=>{const t=q.headers['x-access-token'];
 const{data:g}=await sb.from('access_grants').select('id').eq('token',t||'').eq('video_id',q.params.vid).eq('revoked',false).maybeSingle();
 if(!g)return s.status(403).json({error:'Locked'});
 const{data:v}=await sb.from('videos').select('video_path').eq('id',q.params.vid).single();
 const{data}=await sb.storage.from('videos').createSignedUrl(v.video_path,3600);s.json({url:data.signedUrl})}));

// ---------- ADMIN ----------
app.post('/api/admin/login',(q,s)=>q.body.password===E.ADMIN_PASSWORD?s.json({token:jwt.sign({a:1},E.JWT_SECRET,{expiresIn:'12h'})}):s.status(401).json({error:'Wrong password'}));
const A=(q,s,n)=>{try{jwt.verify((q.headers.authorization||'').slice(7),E.JWT_SECRET);n()}catch{s.status(401).json({error:'Unauthorized'})}};
app.use('/api/admin',A);
app.use('/api/admin/videos',async(q,s,n)=>{if(q.body?.price_usd!==undefined){const m=Number(await setting('min_price')||0);if(Number(q.body.price_usd)<m)return s.status(400).json({error:'Below minimum price $'+m})}n()});
app.get('/api/admin/stats',W(async(q,s)=>{const{data:o}=await sb.from('orders').select('*,videos(title)').order('created_at',{ascending:false}).limit(500);
 const paid=o.filter(x=>x.status==='paid'),per={};paid.forEach(x=>{const t=x.videos?.title||'?';per[t]=(per[t]||0)+Number(x.amount_usd)});
 s.json({revenue_usd:paid.reduce((a,x)=>a+Number(x.amount_usd),0),sales:paid.length,per_video:per,orders:o.slice(0,50)})}));
app.get('/api/admin/videos',W(async(q,s)=>s.json((await sb.from('videos').select('*').order('created_at',{ascending:false})).data)));
app.post('/api/admin/videos',W(async(q,s)=>{const{data}=await sb.from('videos').insert(q.body).select().single();await log('video_create',{id:data.id});s.json(data)}));
app.put('/api/admin/videos/:id',W(async(q,s)=>{const{data}=await sb.from('videos').update(q.body).eq('id',q.params.id).select().single();await log('video_update',{id:q.params.id,...q.body});s.json(data)}));
app.delete('/api/admin/videos/:id',W(async(q,s)=>{await sb.from('videos').delete().eq('id',q.params.id);await log('video_delete',{id:q.params.id});s.json({ok:true})}));
app.post('/api/admin/upload-url',W(async(q,s)=>{const path=Date.now()+'-'+q.body.name.replace(/[^\w.-]/g,'_');
 const{data}=await sb.storage.from(q.body.bucket==='videos'?'videos':'previews').createSignedUploadUrl(path);s.json({path,url:data.signedUrl})}));
app.post('/api/admin/refund/:id',W(async(q,s)=>{await sb.from('orders').update({status:'refunded'}).eq('id',q.params.id);
 await sb.from('access_grants').update({revoked:true}).eq('order_id',q.params.id);await log('refund',{order:q.params.id});s.json({ok:true})}));
app.get('/api/admin/registrations',W(async(q,s)=>s.json((await sb.from('registration_requests').select('*').order('created_at',{ascending:false})).data)));
app.post('/api/admin/registrations/:id/:d',W(async(q,s)=>{await sb.from('registration_requests').update({status:q.params.d==='approve'?'approved':'rejected'}).eq('id',q.params.id);await log('registration_'+q.params.d,{id:q.params.id});s.json({ok:true})}));
app.put('/api/admin/settings',W(async(q,s)=>{for(let[k,v]of Object.entries(q.body)){if(k==='hero_video_path'){k='hero_video';v=pub(v)}await sb.from('site_settings').upsert({key:k,value:String(v)})}await log('settings',q.body);s.json({ok:true})}));
app.get('/api/admin/extra',W(async(q,s)=>{const since=new Date(Date.now()-7*864e5).toISOString();
 const[h,a,c,p]=await Promise.all([sb.from('hits').select('country').gte('created_at',since).limit(10000),sb.from('audit_logs').select('*').order('created_at',{ascending:false}).limit(40),sb.from('copyright_claims').select('*,videos(title)').order('created_at',{ascending:false}).limit(50),sb.from('promos').select('*').order('created_at',{ascending:false})]);
 const by={};h.data.forEach(x=>by[x.country]=(by[x.country]||0)+1);
 s.json({hits7:h.data.length,by,audit:a.data,claims:c.data,promos:p.data,methods:await setting('methods'),min_price:await setting('min_price')})}));
app.post('/api/admin/promos',W(async(q,s)=>{await sb.from('promos').insert({code:String(q.body.code).toUpperCase(),percent:Number(q.body.percent)});await log('promo_create',q.body);s.json({ok:1})}));
app.put('/api/admin/promos/:id',W(async(q,s)=>{await sb.from('promos').update({active:q.body.active}).eq('id',q.params.id);s.json({ok:1})}));
app.post('/api/admin/claims/:id/:d',W(async(q,s)=>{const{data:c}=await sb.from('copyright_claims').update({status:q.params.d==='takedown'?'takedown':'dismissed'}).eq('id',q.params.id).select().single();
 if(q.params.d==='takedown'&&c.video_id)await sb.from('videos').update({status:'removed'}).eq('id',c.video_id);await log('claim_'+q.params.d,{id:q.params.id});s.json({ok:1})}));
app.post('/api/admin/orders/:id/:st',W(async(q,s)=>{const st=q.params.st;if(!['disputed','chargeback'].includes(st))return s.sendStatus(400);
 await sb.from('orders').update({status:st}).eq('id',q.params.id);if(st==='chargeback')await sb.from('access_grants').update({revoked:true}).eq('order_id',q.params.id);await log('order_'+st,{id:q.params.id});s.json({ok:1})}));
app.get('/api/categories',W(async(q,s)=>s.json((await sb.from('categories').select('*').order('name')).data||[])));
app.get('/api/admin/categories',W(async(q,s)=>s.json((await sb.from('categories').select('*').order('name')).data||[])));
app.post('/api/admin/categories',W(async(q,s)=>{const name=String(q.body.name||'').trim();if(!name)return s.status(400).json({error:'Name required'});
 const{error}=await sb.from('categories').insert({name});if(error)return s.status(400).json({error:error.message});await log('category_add',{name});s.json({ok:1})}));
app.put('/api/admin/categories/:id',W(async(q,s)=>{const name=String(q.body.name||'').trim();if(!name)return s.status(400).json({error:'Name required'});
 const{data:old}=await sb.from('categories').select('name').eq('id',q.params.id).single();
 const{error}=await sb.from('categories').update({name}).eq('id',q.params.id);if(error)return s.status(400).json({error:error.message});
 await sb.from('videos').update({category:name}).eq('category',old.name);await log('category_rename',{from:old.name,to:name});s.json({ok:1})}));
app.listen(E.PORT||3000,()=>console.log('VidPro up'));
