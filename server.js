require('dotenv').config();
const express=require('express'),axios=require('axios'),jwt=require('jsonwebtoken'),crypto=require('crypto'),fs=require('fs'),path=require('path'),{Pool}=require('pg');
const E=process.env,db=new Pool({connectionString:E.DATABASE_URL,ssl:E.DATABASE_SSL==='true'?{rejectUnauthorized:false}:false});
const Q=async(t,p=[])=>(await db.query(t,p)).rows,one=async(t,p)=>(await Q(t,p))[0];
const UP=E.UPLOAD_DIR||path.join(__dirname,'uploads'),PUB=path.join(UP,'public'),PRV=path.join(UP,'private');[PUB,PRV].forEach(d=>fs.mkdirSync(d,{recursive:true}));
const app=express();app.use(express.json());app.use(express.static('public'));app.use('/files',express.static(PUB));
const W=f=>(q,s)=>f(q,s).catch(e=>{console.error(e);s.status(500).json({error:e.message})});
const isId=x=>/^[0-9a-f-]{36}$/i.test(String(x));
const setting=async k=>(await one('select value from site_settings where key=$1',[k]))?.value;
const country=q=>(q.headers['x-vercel-ip-country']||q.headers['cf-ipcountry']||'KE').toUpperCase();
const pub=p=>p?'/files/'+p:null;
const shape=(v,r)=>({id:v.id,title:v.title,description:v.description,category:v.category,price_usd:v.price_usd,price_kes:Math.ceil(v.price_usd*r),duration:v.duration,featured:v.featured,posted_by:v.posted_by,created:v.created_at,thumb:pub(v.thumb_path),preview:pub(v.preview_path)});
const mark=async(o,rcpt)=>{const up=await Q("update orders set status='paid',receipt=$2 where id=$1 and status='pending' returning id",[o.id,rcpt]);if(up.length)await Q('insert into access_grants(order_id,video_id,token) values($1,$2,$3)',[o.id,o.video_id,crypto.randomBytes(24).toString('hex')])};
const fail=(id,r)=>Q("update orders set status='failed',fail_reason=$2 where id=$1 and status='pending'",[id,r]);

// ---------- PUBLIC ----------
app.get('/api/config',W(async(q,s)=>{const c=country(q),st=Object.fromEntries((await Q('select * from site_settings')).map(x=>[x.key,x.value]));
 const en=(st.methods||'mpesa,card').split(',');delete st.methods;delete st.min_price;
 s.json({country:c,currency:c==='KE'?'KES':'USD',methods:en.filter(m=>m==='card'||c==='KE'),settings:st})}));
app.get('/api/videos',W(async(q,s)=>{const r=Number(await setting('usd_kes')||129);let sql="select * from videos where status='published' and publish_at<=now()";const p=[];
 if(q.query.category){p.push(q.query.category);sql+=` and category=$${p.length}`}
 if(q.query.q){p.push('%'+q.query.q+'%');sql+=` and title ilike $${p.length}`}
 s.json((await Q(sql+' order by featured desc, created_at desc',p)).map(v=>shape(v,r)))}));
app.get('/api/categories',W(async(q,s)=>s.json(await Q('select * from categories order by name'))));
app.post('/api/register-request',W(async(q,s)=>{await Q('insert into registration_requests(name,email) values($1,$2)',[q.body.name,q.body.email]);s.json({ok:true,message:'Request sent for admin approval.'})}));
app.post('/api/hit',W(async(q,s)=>{await Q('insert into hits(country) values($1)',[country(q)]);s.json({ok:1})}));
app.post('/api/copyright',W(async(q,s)=>{const{video_id,email,details}=q.body;await Q('insert into copyright_claims(video_id,email,details) values($1,$2,$3)',[isId(video_id)?video_id:null,email,details]);s.json({ok:1})}));

// ---------- PAYMENTS ----------
const mbase=()=>['live','production'].includes(E.MPESA_ENV)?'https://api.safaricom.co.ke':'https://sandbox.safaricom.co.ke';
const mtoken=async()=>(await axios.get(mbase()+'/oauth/v1/generate?grant_type=client_credentials',{auth:{username:E.MPESA_KEY,password:E.MPESA_SECRET}})).data.access_token;
const ts=()=>new Date().toISOString().replace(/\D/g,'').slice(0,14);
const isb=()=>E.INTASEND_ENV==='live'?'https://payment.intasend.com':'https://sandbox.intasend.com';
const promo=async(c,usd)=>{if(!c)return{usd};const p=await one('select * from promos where code=$1 and active',[c.toUpperCase()]);return p?{usd:Math.max(0.5,+(usd*(1-p.percent/100)).toFixed(2)),code:p.code}:{usd,bad:1}};
app.post('/api/checkout',W(async(q,s)=>{
 const{video_id,email,code}=q.body,method=q.body.method==='card'?'card':'mpesa';
 const en=(await setting('methods')||'mpesa,card').split(',');
 if(!en.includes(method)||(method==='mpesa'&&country(q)!=='KE'))return s.status(400).json({error:'Payment method unavailable'});
 let phone=String(q.body.phone||'').replace(/\D/g,'');
 if(method==='mpesa'){if(/^0[17]\d{8}$/.test(phone))phone='254'+phone.slice(1);if(!/^254[17]\d{8}$/.test(phone))return s.status(400).json({error:'Invalid M-Pesa number'})}
 else if(!/^\S+@\S+\.\S+$/.test(email||''))return s.status(400).json({error:'Enter a valid email for card payment'});
 const v=isId(video_id)&&await one("select * from videos where id=$1 and status='published'",[video_id]);
 if(!v)return s.status(404).json({error:'Video not found'});
 const pr=await promo(code,Number(v.price_usd));if(pr.bad)return s.status(400).json({error:'Invalid promo code'});
 const rate=Number(await setting('usd_kes')||129),card=method==='card',amt=card?pr.usd:Math.ceil(pr.usd*rate);
 const o=await one('insert into orders(video_id,amount_usd,amount_local,currency,phone,email,method,promo) values($1,$2,$3,$4,$5,$6,$7,$8) returning *',[video_id,pr.usd,amt,card?'USD':'KES',card?null:phone,email||null,method,pr.code||null]);
 try{
  if(card){const[fn,...ln]=String(email.split('@')[0]).split(' ');const r=await axios.post(isb()+'/api/v1/checkout/',{public_key:E.INTASEND_PUBLISHABLE_KEY,amount:amt,currency:'USD',email,first_name:fn,last_name:ln.join(' ')||fn,host:E.BASE_URL,api_ref:o.id,redirect_url:`${E.BASE_URL}/?order=${o.id}`},{timeout:9000,validateStatus:()=>true});
   if(!r.data?.url){console.error('INTASEND',r.status,JSON.stringify(r.data).slice(0,300));throw new Error('intasend')}return s.json({order_id:o.id,url:r.data.url})}
  const t=ts(),pw=Buffer.from(E.MPESA_SHORTCODE+E.MPESA_PASSKEY+t).toString('base64');
  const r=await axios.post(mbase()+'/mpesa/stkpush/v1/processrequest',{BusinessShortCode:E.MPESA_SHORTCODE,Password:pw,Timestamp:t,TransactionType:E.MPESA_TYPE||'CustomerPayBillOnline',Amount:amt,PartyA:phone,PartyB:E.MPESA_TILL||E.MPESA_SHORTCODE,PhoneNumber:phone,CallBackURL:`${E.BASE_URL}/api/mpesa/callback/${E.CALLBACK_SECRET}`,AccountReference:'NaughtyFlex',TransactionDesc:'Video unlock'},{headers:{Authorization:'Bearer '+await mtoken()}});
  await Q('update orders set checkout_id=$2 where id=$1',[o.id,r.data.CheckoutRequestID]);s.json({order_id:o.id})
 }catch(e){console.error(e.response?.data||e.message);await fail(o.id,'provider_error');s.status(502).json({error:'Could not start payment'})}}));
app.post('/api/mpesa/callback/:secret',W(async(q,s)=>{
 if(q.params.secret!==E.CALLBACK_SECRET)return s.sendStatus(403);
 const cb=q.body?.Body?.stkCallback;s.json({ResultCode:0,ResultDesc:'ok'});if(!cb)return;
 const o=await one("select * from orders where checkout_id=$1 and status='pending'",[cb.CheckoutRequestID]);if(!o)return;
 if(cb.ResultCode===0){const items=cb.CallbackMetadata?.Item||[],g=n=>items.find(i=>i.Name===n)?.Value;
  if(Number(g('Amount'))<Number(o.amount_local))return fail(o.id,'amount_mismatch');
  await mark(o,String(g('MpesaReceiptNumber')||''))}
 else await fail(o.id,cb.ResultDesc)}));
app.post('/api/intasend/webhook',W(async(q,s)=>{const b=q.body||{};if(!E.INTASEND_CHALLENGE||b.challenge!==E.INTASEND_CHALLENGE)return s.sendStatus(401);
 const o=isId(b.api_ref)&&await one("select * from orders where id=$1 and method='card'",[b.api_ref]);
 if(!o||o.status!=='pending')return s.json({ok:1});
 if(b.state==='FAILED')await fail(o.id,b.failed_reason||'card_failed');
 else if(b.state==='COMPLETE'){
  const j=(await axios.post(isb()+'/api/v1/payment/status/',{invoice_id:b.invoice_id},{headers:{Authorization:'Bearer '+E.INTASEND_SECRET_KEY},timeout:9000})).data,inv=j.invoice||j;
  const ok=inv.state==='COMPLETE'&&(!inv.api_ref||inv.api_ref===o.id)&&+inv.value>=+o.amount_usd*0.9;
  if(ok)await mark(o,String(b.invoice_id||''));else await fail(o.id,'mismatch')}
 s.json({ok:1})}));
app.get('/api/order/:id',W(async(q,s)=>{const o=isId(q.params.id)&&await one('select id,status,fail_reason,video_id from orders where id=$1',[q.params.id]);
 if(!o)return s.sendStatus(404);const g=o.status==='paid'&&await one('select token from access_grants where order_id=$1',[o.id]);
 s.json({status:o.status,reason:o.fail_reason,video_id:o.video_id,token:g?g.token:null})}));

// ---------- PRIVATE VIDEO (signed, expiring links) ----------
const sign=(v,e)=>crypto.createHmac('sha256',E.JWT_SECRET).update(v+'.'+e).digest('hex');
app.get('/api/watch/:vid',W(async(q,s)=>{const t=q.headers['x-access-token'];
 const g=isId(q.params.vid)&&await one('select 1 from access_grants where token=$1 and video_id=$2 and not revoked',[t||'',q.params.vid]);
 if(!g)return s.status(403).json({error:'Locked'});const exp=Date.now()+36e5;s.json({url:`/stream/${q.params.vid}?exp=${exp}&sig=${sign(q.params.vid,exp)}`})}));
app.get('/stream/:vid',W(async(q,s)=>{const{exp,sig}=q.query,ok=sig&&Number(exp)>Date.now()&&sig.length===64&&crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(sign(q.params.vid,exp)));
 if(!ok)return s.sendStatus(403);const v=await one('select video_path from videos where id=$1',[q.params.vid]);if(!v||!v.video_path)return s.sendStatus(404);
 s.set('Cache-Control','private, no-store');s.sendFile(path.join(PRV,path.basename(v.video_path)))}));

// ---------- ADMIN ----------
app.post('/api/admin/login',(q,s)=>q.body.password===E.ADMIN_PASSWORD?s.json({token:jwt.sign({a:1},E.JWT_SECRET,{expiresIn:'12h'})}):s.status(401).json({error:'Wrong password'}));
const A=(q,s,n)=>{try{jwt.verify((q.headers.authorization||'').slice(7),E.JWT_SECRET);n()}catch{s.status(401).json({error:'Unauthorized'})}};
app.use('/api/admin',A);
app.use('/api/admin/videos',async(q,s,n)=>{if(q.body?.price_usd!==undefined){const m=Number(await setting('min_price')||0);if(Number(q.body.price_usd)<m)return s.status(400).json({error:'Below minimum price $'+m})}n()});
const VF=['title','description','category','price_usd','duration','video_path','preview_path','thumb_path','featured','status','publish_at','posted_by'],pick=b=>Object.keys(b||{}).filter(k=>VF.includes(k));
const T=(s,f)=>f().then(()=>s.json({ok:1})).catch(e=>s.status(400).json({error:e.message}));
app.put('/api/admin/upload/:bucket/:name',(q,s)=>{const name=Date.now()+'-'+q.params.name.replace(/[^\w.-]/g,'_'),w=fs.createWriteStream(path.join(q.params.bucket==='videos'?PRV:PUB,name));
 q.pipe(w);w.on('finish',()=>s.json({path:name}));w.on('error',()=>s.status(500).json({error:'Write failed'}));q.on('aborted',()=>w.destroy())});
app.get('/api/admin/stats',W(async(q,s)=>{const o=await Q('select o.*,v.title from orders o left join videos v on v.id=o.video_id order by o.created_at desc limit 500');
 const paid=o.filter(x=>x.status==='paid'),per={};o.forEach(x=>x.videos={title:x.title});paid.forEach(x=>{const t=x.title||'?';per[t]=(per[t]||0)+Number(x.amount_usd)});
 s.json({revenue_usd:paid.reduce((a,x)=>a+Number(x.amount_usd),0),sales:paid.length,per_video:per,orders:o.slice(0,50)})}));
app.get('/api/admin/videos',W(async(q,s)=>s.json(await Q('select * from videos order by created_at desc'))));
app.post('/api/admin/videos',W(async(q,s)=>{const k=pick(q.body);s.json(await one(`insert into videos(${k.join(',')}) values(${k.map((_,i)=>'$'+(i+1))}) returning *`,k.map(x=>q.body[x])))}));
app.put('/api/admin/videos/:id',W(async(q,s)=>{const k=pick(q.body);if(!isId(q.params.id)||!k.length)return s.sendStatus(400);
 s.json(await one(`update videos set ${k.map((x,i)=>`${x}=$${i+2}`)} where id=$1 returning *`,[q.params.id,...k.map(x=>q.body[x])]))}));
app.delete('/api/admin/videos/:id',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);await Q('delete from videos where id=$1',[q.params.id]);s.json({ok:true})}));
app.post('/api/admin/refund/:id',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);await Q("update orders set status='refunded' where id=$1",[q.params.id]);await Q('update access_grants set revoked=true where order_id=$1',[q.params.id]);s.json({ok:true})}));
app.get('/api/admin/registrations',W(async(q,s)=>s.json(await Q('select * from registration_requests order by created_at desc'))));
app.post('/api/admin/registrations/:id/:d',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);await Q('update registration_requests set status=$2 where id=$1',[q.params.id,q.params.d==='approve'?'approved':'rejected']);s.json({ok:true})}));
app.put('/api/admin/settings',W(async(q,s)=>{for(let[k,v]of Object.entries(q.body)){if(k==='hero_video_path'){k='hero_video';v=pub(v)}
 await Q('insert into site_settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value',[k,String(v)])}s.json({ok:true})}));
app.get('/api/admin/categories',W(async(q,s)=>s.json(await Q('select * from categories order by name'))));
app.post('/api/admin/categories',(q,s)=>{const n=String(q.body.name||'').trim();if(!n)return s.status(400).json({error:'Name required'});T(s,()=>Q('insert into categories(name) values($1)',[n]))});
app.put('/api/admin/categories/:id',(q,s)=>{const n=String(q.body.name||'').trim();if(!n||!isId(q.params.id))return s.status(400).json({error:'Name required'});
 T(s,async()=>{const old=await one('select name from categories where id=$1',[q.params.id]);await Q('update categories set name=$2 where id=$1',[q.params.id,n]);await Q('update videos set category=$2 where category=$1',[old.name,n])})});
app.get('/api/admin/extra',W(async(q,s)=>{const by={};let h=0;(await Q("select country,count(*)::int n from hits where created_at>now()-interval '7 days' group by country")).forEach(x=>{by[x.country]=x.n;h+=x.n});
 s.json({hits7:h,by,claims:await Q("select c.*,json_build_object('title',v.title) as videos from copyright_claims c left join videos v on v.id=c.video_id order by c.created_at desc limit 50"),promos:await Q('select * from promos order by created_at desc'),methods:await setting('methods'),min_price:await setting('min_price')})}));
app.post('/api/admin/promos',(q,s)=>T(s,()=>Q('insert into promos(code,percent) values($1,$2)',[String(q.body.code).toUpperCase(),Number(q.body.percent)])));
app.put('/api/admin/promos/:id',(q,s)=>isId(q.params.id)?T(s,()=>Q('update promos set active=$2 where id=$1',[q.params.id,!!q.body.active])):s.sendStatus(400));
app.post('/api/admin/claims/:id/:d',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);const c=await one('update copyright_claims set status=$2 where id=$1 returning *',[q.params.id,q.params.d==='takedown'?'takedown':'dismissed']);
 if(q.params.d==='takedown'&&c.video_id)await Q("update videos set status='removed' where id=$1",[c.video_id]);s.json({ok:1})}));
app.post('/api/admin/orders/:id/:st',W(async(q,s)=>{const st=q.params.st;if(!['disputed','chargeback'].includes(st)||!isId(q.params.id))return s.sendStatus(400);
 await Q('update orders set status=$2 where id=$1',[q.params.id,st]);if(st==='chargeback')await Q('update access_grants set revoked=true where order_id=$1',[q.params.id]);s.json({ok:1})}));

db.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8')).then(()=>{const srv=app.listen(E.PORT||3000,()=>console.log('Naughty Flex up'));srv.requestTimeout=0}).catch(e=>{console.error('DB setup failed:',e.message);process.exit(1)});
