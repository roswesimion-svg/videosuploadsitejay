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
const mark=async(o,rcpt)=>{const up=await Q("update orders set status='paid',receipt=$2 where id=$1 and status in ('pending','review') returning id",[o.id,rcpt]);if(up.length)await Q('insert into access_grants(order_id,video_id,token) values($1,$2,$3)',[o.id,o.video_id,crypto.randomBytes(24).toString('hex')])};
const fail=(id,r)=>Q("update orders set status='failed',fail_reason=$2 where id=$1 and status in ('pending','review')",[id,r]);
app.set('trust proxy',1);

// ---------- small helpers: rate limit, visitor id, reactions, ffmpeg ----------
const HITS={};
const rl=(name,max,win=60000)=>(q,s,n)=>{const k=name+q.ip+(q.headers['x-visitor']||''),now=Date.now(),a=HITS[k]=(HITS[k]||[]).filter(t=>now-t<win);if(a.length>=max)return s.status(429).json({error:'Too many requests, please slow down'});a.push(now);n()};
setInterval(()=>{for(const k in HITS)if(!HITS[k].length||Date.now()-HITS[k][HITS[k].length-1]>120000)delete HITS[k]},120000).unref();
const vis=q=>{const v=String(q.headers['x-visitor']||'');return /^[\w-]{16,64}$/.test(v)?v:null};
const EMO=['❤️','😍','🥵','🔥','🥰','🤝','🤤','👍','😋','🫡'];
const rx=async(ids,v)=>{const R={};if(!ids.length)return R;ids.forEach(i=>R[i]={reactions:{},mine:null});
 (await Q('select video_id,emoji,count(*)::int n from video_reactions where video_id=any($1::uuid[]) group by 1,2',[ids])).forEach(x=>{if(R[x.video_id])R[x.video_id].reactions[x.emoji]=x.n});
 if(v)(await Q('select video_id,emoji from video_reactions where video_id=any($1::uuid[]) and visitor=$2',[ids,v])).forEach(x=>{if(R[x.video_id])R[x.video_id].mine=x.emoji});return R};
const {execFile}=require('child_process');
let FF=false;execFile('ffmpeg',['-version'],e=>{FF=!e;console.log(FF?'ffmpeg found: automatic thumbnails ON':'ffmpeg not found: thumbnails are generated in the admin browser instead')});
const run=(c,a)=>new Promise((res,rej)=>execFile(c,a,{timeout:180000,maxBuffer:1<<20},(e,o,er)=>e?rej(e):res(String(o)+String(er))));
const rm=(dir,f)=>{if(f)fs.unlink(path.join(dir,path.basename(f)),()=>{})};
const fmtDur=x=>{x=Math.round(x);const h=Math.floor(x/3600),m=Math.floor(x%3600/60),t=x%60,p=n=>String(n).padStart(2,'0');return h?`${h}:${p(m)}:${p(t)}`:`${m}:${p(t)}`};
// Fills in a missing thumbnail / 30s preview / duration using ffmpeg. force=true makes a fresh thumbnail.
const autoMedia=async(id,o={})=>{if(!FF)return false;const v=await one('select * from videos where id=$1',[id]);if(!v||!v.video_path)return false;
 const src=path.join(PRV,path.basename(v.video_path)),base=Date.now()+'-auto-'+String(id).slice(0,8),set={};let d=0;
 try{d=parseFloat(await run('ffprobe',['-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',src]))||0}catch{}
 if(d&&!v.duration)set.duration=fmtDur(d);
 if(o.force||!v.thumb_path){const at=o.at!=null?Number(o.at):Math.min(5,(d*0.1)||1),f=base+'.jpg';
  try{await run('ffmpeg',['-y','-ss',String(at),'-i',src,'-frames:v','1','-vf','scale=640:-2','-q:v','4',path.join(PUB,f)]);set.thumb_path=f}catch(e){console.error('thumb failed',e.message)}}
 if(!v.preview_path){const f=base+'.mp4';
  try{await run('ffmpeg',['-y','-i',src,'-t','30','-c','copy','-movflags','+faststart',path.join(PUB,f)]);set.preview_path=f}catch(e){console.error('preview failed',e.message)}}
 const k=Object.keys(set);if(!k.length)return false;
 await Q(`update videos set ${k.map((x,i)=>`${x}=$${i+2}`)} where id=$1`,[id,...k.map(x=>set[x])]);
 if(set.thumb_path&&v.thumb_path)rm(PUB,v.thumb_path);return true};

// ---------- PUBLIC ----------
app.get('/api/config',W(async(q,s)=>{const c=country(q),st=Object.fromEntries((await Q('select * from site_settings')).map(x=>[x.key,x.value]));
 const en=(st.methods||'mpesa,manual,card').split(',');
 ['methods','min_price','migrated_v2','pay_number','pay_type','pay_account','pay_name'].forEach(k=>delete st[k]);
 s.json({country:c,currency:c==='KE'?'KES':'USD',methods:en.filter(m=>m==='card'||c==='KE'),settings:st})}));
app.get('/api/videos',W(async(q,s)=>{const r=Number(await setting('usd_kes')||129);let sql="select * from videos where status='published' and publish_at<=now()";const p=[];
 if(q.query.category){p.push(q.query.category);sql+=` and category=$${p.length}`}
 if(q.query.q){p.push('%'+q.query.q+'%');sql+=` and title ilike $${p.length}`}
 const rows=await Q(sql+' order by featured desc, created_at desc',p),R=await rx(rows.map(v=>v.id),vis(q));
 s.json(rows.map(v=>({...shape(v,r),...(R[v.id]||{reactions:{},mine:null})})))}));
app.get('/api/categories',W(async(q,s)=>s.json(await Q('select * from categories order by name'))));
app.post('/api/register-request',W(async(q,s)=>{await Q('insert into registration_requests(name,email) values($1,$2)',[q.body.name,q.body.email]);s.json({ok:true,message:'Request sent for admin approval.'})}));
app.post('/api/hit',W(async(q,s)=>{await Q('insert into hits(country) values($1)',[country(q)]);s.json({ok:1})}));
app.post('/api/copyright',W(async(q,s)=>{const{video_id,email,details}=q.body;await Q('insert into copyright_claims(video_id,email,details) values($1,$2,$3)',[isId(video_id)?video_id:null,email,details]);s.json({ok:1})}));

// ---------- PAYMENTS ----------
const mbase=()=>['live','production'].includes(E.MPESA_ENV)?'https://api.safaricom.co.ke':'https://sandbox.safaricom.co.ke';
const mtoken=async()=>(await axios.get(mbase()+'/oauth/v1/generate?grant_type=client_credentials',{auth:{username:E.MPESA_KEY,password:E.MPESA_SECRET}})).data.access_token;
const ts=()=>new Date().toISOString().replace(/\D/g,'').slice(0,14);
const isb=()=>E.INTASEND_ENV==='live'?'https://payment.intasend.com':'https://sandbox.intasend.com';
const promo=async(c,usd)=>{if(!c)return{usd};const p=await one('select * from promos where code=$1 and active',[c.toUpperCase()]);return p?{usd:Math.max(0.3,+(usd*(1-p.percent/100)).toFixed(2)),code:p.code}:{usd,bad:1}};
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
  const r=await axios.post(mbase()+'/mpesa/stkpush/v1/processrequest',{BusinessShortCode:E.MPESA_SHORTCODE,Password:pw,Timestamp:t,TransactionType:E.MPESA_TYPE||'CustomerPayBillOnline',Amount:amt,PartyA:phone,PartyB:E.MPESA_TILL||E.MPESA_SHORTCODE,PhoneNumber:phone,CallBackURL:`${E.BASE_URL}/api/pay/stk/${E.CALLBACK_SECRET}`,AccountReference:'NaughtyFlex',TransactionDesc:'Video unlock'},{headers:{Authorization:'Bearer '+await mtoken()}});
  await Q('update orders set checkout_id=$2 where id=$1',[o.id,r.data.CheckoutRequestID]);s.json({order_id:o.id})
 }catch(e){console.error(e.response?.data||e.message);await fail(o.id,'provider_error');s.status(502).json({error:'Could not start payment'})}}));
app.post(['/api/mpesa/callback/:secret','/api/pay/stk/:secret'],W(async(q,s)=>{
 if(q.params.secret!==E.CALLBACK_SECRET)return s.sendStatus(403);
 const cb=q.body?.Body?.stkCallback;s.json({ResultCode:0,ResultDesc:'ok'});if(!cb)return;
 const o=await one("select * from orders where checkout_id=$1 and status='pending'",[cb.CheckoutRequestID]);if(!o)return;
 if(cb.ResultCode===0){const items=cb.CallbackMetadata?.Item||[],g=n=>items.find(i=>i.Name===n)?.Value;
  if(Number(g('Amount'))<Number(o.amount_local))return fail(o.id,'amount_mismatch');
  const rc=String(g('MpesaReceiptNumber')||'').toUpperCase();
  if(rc)await Q("insert into mpesa_payments(receipt,amount,phone,source,order_id) values($1,$2,$3,'stk',$4) on conflict(receipt) do update set order_id=coalesce(mpesa_payments.order_id,excluded.order_id)",[rc,Number(g('Amount'))||0,String(g('PhoneNumber')||''),o.id]);
  await mark(o,rc)}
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
app.use('/api/admin/videos',async(q,s,n)=>{if(q.body?.price_usd!==undefined){const m=Number(await setting('min_price')||0.3),x=Number(q.body.price_usd);if(!(x>=m))return s.status(400).json({error:'Price must be at least $'+m});if(x>999999)return s.status(400).json({error:'Price too high'})}n()});
const VF=['title','description','category','price_usd','duration','video_path','preview_path','thumb_path','featured','status','publish_at','posted_by'],pick=b=>Object.keys(b||{}).filter(k=>VF.includes(k));
const T=(s,f)=>f().then(()=>s.json({ok:1})).catch(e=>s.status(400).json({error:e.message}));
app.put('/api/admin/upload/:bucket/:name',(q,s)=>{const name=Date.now()+'-'+q.params.name.replace(/[^\w.-]/g,'_'),w=fs.createWriteStream(path.join(q.params.bucket==='videos'?PRV:PUB,name));
 q.pipe(w);w.on('finish',()=>s.json({path:name}));w.on('error',()=>s.status(500).json({error:'Write failed'}));q.on('aborted',()=>w.destroy())});
app.get('/api/admin/stats',W(async(q,s)=>{const o=await Q('select o.*,v.title from orders o left join videos v on v.id=o.video_id order by o.created_at desc limit 500');
 const paid=o.filter(x=>x.status==='paid'),per={};o.forEach(x=>x.videos={title:x.title});paid.forEach(x=>{const t=x.title||'?';per[t]=(per[t]||0)+Number(x.amount_usd)});
 s.json({revenue_usd:paid.reduce((a,x)=>a+Number(x.amount_usd),0),sales:paid.length,per_video:per,orders:o.slice(0,50)})}));
app.get('/api/admin/videos',W(async(q,s)=>s.json(await Q('select * from videos order by created_at desc'))));
app.post('/api/admin/videos',W(async(q,s)=>{const k=pick(q.body),row=await one(`insert into videos(${k.join(',')}) values(${k.map((_,i)=>'$'+(i+1))}) returning *`,k.map(x=>q.body[x]));
 if(row.video_path&&(!row.thumb_path||!row.preview_path||!row.duration))autoMedia(row.id).catch(e=>console.error('autoMedia',e.message));s.json(row)}));
app.put('/api/admin/videos/:id',W(async(q,s)=>{const k=pick(q.body);if(!isId(q.params.id)||!k.length)return s.sendStatus(400);
 const old=await one('select * from videos where id=$1',[q.params.id]);if(!old)return s.sendStatus(404);
 const nu=await one(`update videos set ${k.map((x,i)=>`${x}=$${i+2}`)} where id=$1 returning *`,[q.params.id,...k.map(x=>q.body[x])]);
 for(const[f,dir]of[['video_path',PRV],['preview_path',PUB],['thumb_path',PUB]])if(k.includes(f)&&old[f]&&old[f]!==nu[f])rm(dir,old[f]);
 if(k.includes('video_path')&&nu.video_path!==old.video_path)autoMedia(nu.id).catch(()=>{});
 s.json(nu)}));
app.post('/api/admin/videos/:id/autothumb',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);if(!FF)return s.status(400).json({error:'ffmpeg is not installed on this server. Use the thumbnail picker when editing the video.'});
 const ok=await autoMedia(q.params.id,{force:true,at:q.body?.at});s.json({ok:!!ok})}));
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
app.post('/api/admin/orders/:id/:st',W(async(q,s)=>{const st=q.params.st;if(!isId(q.params.id))return s.sendStatus(400);
 if(st==='approve'||st==='reject'){const o=await one("select * from orders where id=$1 and status in ('pending','review')",[q.params.id]);if(!o)return s.status(404).json({error:'Order is not waiting'});
  if(st==='approve'){if(o.receipt)await Q('update mpesa_payments set order_id=$2 where receipt=$1 and order_id is null',[o.receipt,o.id]);await mark(o,o.receipt||'admin-approved')}
  else await fail(o.id,'We could not verify this payment. Please contact support via live chat.');return s.json({ok:1})}
 if(!['disputed','chargeback'].includes(st))return s.sendStatus(400);
 await Q('update orders set status=$2 where id=$1',[q.params.id,st]);if(st==='chargeback')await Q('update access_grants set revoked=true where order_id=$1',[q.params.id]);s.json({ok:1})}));

// ---------- PRICE QUOTE (promo aware) ----------
app.post('/api/quote',W(async(q,s)=>{const v=isId(q.body.video_id)&&await one("select price_usd from videos where id=$1 and status='published'",[q.body.video_id]);if(!v)return s.sendStatus(404);
 const pr=await promo(q.body.code,Number(v.price_usd));if(pr.bad)return s.json({bad:1});const rate=Number(await setting('usd_kes')||129);s.json({usd:pr.usd,kes:Math.ceil(pr.usd*rate)})}));

// ---------- M-PESA: MANUAL CODE ENTRY (Kenya) ----------
// The customer pays to the Till/Paybill by hand, then types the 10-character code from the SMS.
// We verify it against payments Safaricom reported to our C2B confirmation URL (table mpesa_payments).
// If Safaricom has not reported it yet the order waits in 'review' and unlocks automatically when it arrives (or when admin approves).
const CODE=/^[A-Z0-9]{10}$/;
const settle=async o=>{const p=await one('select * from mpesa_payments where receipt=$1',[o.receipt]);if(!p)return'wait';
 if(p.order_id===o.id){await mark(o,o.receipt);return'ok'}
 const c=await one('update mpesa_payments set order_id=$2 where receipt=$1 and order_id is null returning *',[o.receipt,o.id]);
 if(!c){await fail(o.id,'This M-Pesa code has already been used.');return'used'}
 if(Number(c.amount)<Number(o.amount_local)){await Q('update mpesa_payments set order_id=null where receipt=$1',[o.receipt]);await fail(o.id,`That code is for KSh ${c.amount} but this video costs KSh ${o.amount_local}.`);return'short'}
 await mark(o,o.receipt);return'ok'};
app.post('/api/checkout/manual',rl('manual',8),W(async(q,s)=>{
 const en=(await setting('methods')||'mpesa,manual,card').split(',');
 if(country(q)!=='KE'||!en.includes('manual'))return s.status(400).json({error:'Manual M-Pesa payment is unavailable'});
 const receipt=String(q.body.mpesa_code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
 if(!CODE.test(receipt))return s.status(400).json({error:'Enter the 10-character M-Pesa code from your SMS, e.g. SGH7K4X9PQ'});
 const v=isId(q.body.video_id)&&await one("select * from videos where id=$1 and status='published'",[q.body.video_id]);if(!v)return s.status(404).json({error:'Video not found'});
 const ex=await one("select * from orders where receipt=$1 and status in ('review','paid') and method='mpesa_manual'",[receipt]);
 if(ex&&ex.status==='paid')return s.status(400).json({error:'This code was already used. If you lost access to your video, message us on live chat.'});
 if(ex&&ex.video_id===v.id)return s.json({order_id:ex.id});
 if(ex)return s.status(400).json({error:'This code is already being used for another order.'});
 const pr=await promo(q.body.code,Number(v.price_usd));if(pr.bad)return s.status(400).json({error:'Invalid promo code'});
 const rate=Number(await setting('usd_kes')||129),amt=Math.ceil(pr.usd*rate),phone=String(q.body.phone||'').replace(/\D/g,'').slice(0,15)||null;
 const o=await one("insert into orders(video_id,amount_usd,amount_local,currency,phone,method,status,receipt,promo) values($1,$2,$3,'KES',$4,'mpesa_manual','review',$5,$6) returning *",[v.id,pr.usd,amt,phone,receipt,pr.code||null]);
 await settle(o);const now=await one('select id,status,fail_reason from orders where id=$1',[o.id]);
 if(now.status==='failed')return s.status(400).json({error:now.fail_reason});
 s.json({order_id:o.id,status:now.status})}));

// Safaricom C2B URLs (Daraja rejects URLs containing the word "mpesa", so these paths avoid it)
app.post('/api/pay/c2b/:secret/validate',(q,s)=>q.params.secret!==E.CALLBACK_SECRET?s.sendStatus(403):s.json({ResultCode:0,ResultDesc:'Accepted'}));
app.post('/api/pay/c2b/:secret/confirm',W(async(q,s)=>{if(q.params.secret!==E.CALLBACK_SECRET)return s.sendStatus(403);
 s.json({ResultCode:0,ResultDesc:'Accepted'});const b=q.body||{},r=String(b.TransID||'').toUpperCase();if(!r)return;
 await Q("insert into mpesa_payments(receipt,amount,phone,account,source) values($1,$2,$3,$4,'c2b') on conflict(receipt) do nothing",[r,Number(b.TransAmount)||0,b.MSISDN?String(b.MSISDN):null,b.BillRefNumber||null]);
 const o=await one("select * from orders where method='mpesa_manual' and status='review' and receipt=$1 order by created_at limit 1",[r]);if(o)await settle(o)}));

// ---------- REACTIONS ----------
app.post('/api/react',rl('react',40),W(async(q,s)=>{const v=vis(q),{video_id,emoji}=q.body||{};if(!v||!isId(video_id)||!EMO.includes(emoji))return s.sendStatus(400);
 const cur=await one('select emoji from video_reactions where video_id=$1 and visitor=$2',[video_id,v]);
 if(cur&&cur.emoji===emoji)await Q('delete from video_reactions where video_id=$1 and visitor=$2',[video_id,v]);
 else await Q('insert into video_reactions(video_id,visitor,emoji) values($1,$2,$3) on conflict(video_id,visitor) do update set emoji=excluded.emoji',[video_id,v,emoji]);
 s.json((await rx([video_id],v))[video_id])}));

// ---------- LIVE CHAT (visitor side) ----------
app.get('/api/chat',W(async(q,s)=>{const v=vis(q);if(!v)return s.json({messages:[]});const t=await one('select * from chat_threads where visitor=$1',[v]);if(!t)return s.json({messages:[]});
 s.json({name:t.name,messages:await Q('select id,sender,body,created_at from chat_messages where thread_id=$1 and id>$2 order by id limit 200',[t.id,Number(q.query.since)||0])})}));
app.post('/api/chat',rl('chat',15),W(async(q,s)=>{const v=vis(q),body=String(q.body.body||'').trim().slice(0,1000);if(!v||!body)return s.status(400).json({error:'Type a message first'});
 const name=String(q.body.name||'').trim().slice(0,60)||null,contact=String(q.body.contact||'').trim().slice(0,80)||null;
 const t=await one("insert into chat_threads(visitor,name,contact,admin_unread) values($1,$2,$3,1) on conflict(visitor) do update set name=coalesce(excluded.name,chat_threads.name),contact=coalesce(excluded.contact,chat_threads.contact),last_at=now(),status='open',admin_unread=chat_threads.admin_unread+1 returning id",[v,name,contact]);
 s.json(await one("insert into chat_messages(thread_id,sender,body) values($1,'user',$2) returning id,sender,body,created_at",[t.id,body]))}));

// ---------- ADMIN: chat, system info, M-Pesa setup ----------
app.get('/api/admin/chat',W(async(q,s)=>{const t=await Q("select t.id,t.name,t.contact,t.status,t.admin_unread,t.last_at,(select body from chat_messages m where m.thread_id=t.id order by id desc limit 1) as last from chat_threads t order by t.last_at desc limit 100");
 s.json({threads:t,unread:t.reduce((a,x)=>a+x.admin_unread,0)})}));
app.get('/api/admin/chat/:id',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);const t=await one('select * from chat_threads where id=$1',[q.params.id]);if(!t)return s.sendStatus(404);
 await Q('update chat_threads set admin_unread=0 where id=$1',[t.id]);
 s.json({thread:{id:t.id,name:t.name,contact:t.contact,status:t.status},messages:await Q('select id,sender,body,created_at from chat_messages where thread_id=$1 and id>$2 order by id limit 300',[t.id,Number(q.query.since)||0])})}));
app.post('/api/admin/chat/:id',W(async(q,s)=>{const body=String(q.body.body||'').trim().slice(0,2000);if(!isId(q.params.id)||!body)return s.sendStatus(400);
 const m=await one("insert into chat_messages(thread_id,sender,body) values($1,'admin',$2) returning id,sender,body,created_at",[q.params.id,body]);await Q('update chat_threads set last_at=now() where id=$1',[q.params.id]);s.json(m)}));
app.post('/api/admin/chat/:id/close',W(async(q,s)=>{if(!isId(q.params.id))return s.sendStatus(400);await Q("update chat_threads set status='closed' where id=$1",[q.params.id]);s.json({ok:1})}));
app.get('/api/admin/system',W(async(q,s)=>{const b=E.BASE_URL||'',sec=E.CALLBACK_SECRET||'(set CALLBACK_SECRET)';
 s.json({ffmpeg:FF,urls:{stk:`${b}/api/pay/stk/${sec}`,confirm:`${b}/api/pay/c2b/${sec}/confirm`,validate:`${b}/api/pay/c2b/${sec}/validate`,intasend:`${b}/api/intasend/webhook`},
  pay:{number:await setting('pay_number')||'',type:await setting('pay_type')||'till',account:await setting('pay_account')||'',name:await setting('pay_name')||''},usd_kes:Number(await setting('usd_kes')||129)})}));
app.post('/api/admin/c2b/register',W(async(q,s)=>{const b=E.BASE_URL||'',sec=E.CALLBACK_SECRET||'';
 try{const r=await axios.post(mbase()+'/mpesa/c2b/v2/registerurl',{ShortCode:E.MPESA_SHORTCODE,ResponseType:'Completed',ConfirmationURL:`${b}/api/pay/c2b/${sec}/confirm`,ValidationURL:`${b}/api/pay/c2b/${sec}/validate`},{headers:{Authorization:'Bearer '+await mtoken()},timeout:15000});s.json({ok:1,result:r.data})}
 catch(e){s.status(502).json({error:JSON.stringify(e.response?.data||e.message)})}}));


// ---------- ADMIN: M-Pesa payments received (read codes from SMS text / statement, auto-approve waiting orders) ----------
const parseSms=t=>{const out=[];String(t||'').split(/\n\s*\n|\r?\n(?=[A-Z0-9]{10}\s+Confirmed)/i).forEach(b=>{const m=b.match(/\b([A-Z0-9]{10})\s+Confirmed/i);if(!m)return;
 const a=b.match(/(?:received|paid|sent)\s+(?:to\s+)?Ksh\.?\s?([\d,]+(?:\.\d+)?)/i)||b.match(/Ksh\.?\s?([\d,]+(?:\.\d+)?)/i);if(!a)return;
 const ph=b.match(/\b(?:\+?254|0)[17]\d{8}\b/);out.push({receipt:m[1].toUpperCase(),amount:Number(a[1].replace(/,/g,'')),phone:ph?ph[0]:null})});return out};
app.post('/api/admin/payments/import',W(async(q,s)=>{const list=parseSms(q.body.text);let added=0,approved=0;
 for(const p of list){const r=await Q("insert into mpesa_payments(receipt,amount,phone,source) values($1,$2,$3,'sms') on conflict(receipt) do nothing returning receipt",[p.receipt,p.amount,p.phone]);if(r.length)added++;
  const o=await one("select * from orders where method='mpesa_manual' and status='review' and receipt=$1 order by created_at limit 1",[p.receipt]);if(o&&await settle(o)==='ok')approved++}
 s.json({found:list.length,added,approved})}));
app.get('/api/admin/payments',W(async(q,s)=>s.json(await Q("select p.receipt,p.amount,p.phone,p.source,p.created_at,p.order_id,o.status order_status from mpesa_payments p left join orders o on o.id=p.order_id order by p.created_at desc limit 60"))));

db.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8')).then(()=>{const srv=app.listen(E.PORT||3000,()=>console.log('Naughty Flex up'));srv.requestTimeout=0}).catch(e=>{console.error('DB setup failed:',e.message);process.exit(1)});
