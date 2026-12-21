// From repository root, node --import tsx server/scripts/journey-check.mts
// Install @electric-sql/pglite and smtp-server in QA_DEPS first.
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import express from 'express'
const require=createRequire(process.env.QA_DEPS+'/package.json')
const {PGlite}=require('@electric-sql/pglite')
const {SMTPServer}=require('smtp-server')
const db=new PGlite()
const id='00000000-0000-4000-8000-000000000010',email='test@example.invalid'
Object.assign(process.env,{SUPABASE_URL:'http://127.0.0.1:1',SUPABASE_SERVICE_ROLE_KEY:'local-only',SUPABASE_ANON_KEY:'local-only',STRIPE_SECRET_KEY:'sk_test_fixture',STRIPE_WEBHOOK_SECRET:'fixture_webhook',TRACKING_SECRET:'local-only-fixture',ENCRYPTION_KEY:'a'.repeat(64),SMTP_RELAY_URL:'',SMTP_RELAY_SECRET:'',REDIS_URL:''})
await db.exec(`create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users(id uuid primary key,created_at timestamptz default now(),deleted_at timestamptz,invited_at timestamptz,is_anonymous boolean default false,email_confirmed_at timestamptz,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
create table subscriptions(user_id uuid,status text,stripe_subscription_id text);
create table billing_payments(user_id uuid,kind text,amount_usd numeric);
create table smtp_accounts(user_id uuid,is_seed boolean,is_active boolean,is_verified boolean);
create table campaigns(user_id uuid,id int,started_at timestamptz,status text);
create table campaign_activities(campaign_id int,activity_type text,occurred_at timestamptz default now());`)
for(const file of ['signup-counts','activation'])await db.exec(readFileSync('docs/'+file+'.sql','utf8'))
const {supabaseAdmin:admin}=await import('../src/config/supabase.ts')
const tasks:any[]=[]
;(admin as any).rpc=(name:string,params:any)=>{
 const task=db.query('select public.'+name+'($1,$2)',Object.values(params)).then(()=>({error:null}))
 tasks.push(task)
 return Object.assign(task,{abortSignal:()=>task})
}
const report=async()=>{await Promise.all(tasks);return (await db.query(readFileSync('docs/conversion-report.sql','utf8'))).rows[0]}
const {platformRoutes}=await import('../src/routes/platform.routes.ts')
const api=express()
api.use(express.json(),platformRoutes)
const server=api.listen(0,'127.0.0.1')
await new Promise(r=>server.once('listening',r))
const event=async(kind:string,extra={})=>(await fetch('http://127.0.0.1:'+(server.address() as any).port+'/conversion',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind,placement:'hero',...extra})})).status
assert.equal(await event('signup',{email}),400)
for(const kind of ['landing','signup','submit','verify_prompt'])assert.equal(await event(kind),204)
assert.equal((await db.query('select count(*) n from signup_counts')).rows[0].n,4)
server.close()
await db.query(`insert into auth.users(id,raw_app_meta_data,raw_user_meta_data) values ($1,'{"provider":"email"}','{"signup_entry":"hero"}')`,[id])
assert.equal((await report()).verified,0)
await db.exec('update auth.users set email_confirmed_at=now()')
assert.equal((await report()).verified,1)
console.log('PASS HTTP counters, reject email payload, signup fixture and confirmation')
const {billingController}=await import('../src/controllers/billing.controller.ts')
const {stripeService}=await import('../src/services/stripe.service.ts')
const stripe:any=stripeService.client()
;(admin as any).from=()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{stripe_customer_id:'cus_fixture'}})})})})
stripe.subscriptions.list=async()=>({data:[]})
stripe.checkout.sessions.create=async(opts:any)=>{
 assert.equal(opts.payment_method_collection,'always')
 assert.equal(opts.subscription_data.trial_period_days,10)
 return {url:'https://checkout.stripe.com/fixture'}
}
const req:any={userId:id,userEmail:email,body:{plan:'growth',interval:'monthly'},query:{verify:'1'},params:{id:'1'}}
const res:any={json:(x:any)=>x,status:()=>res}
const fail=(e:any)=>{throw e}
await billingController.checkout(req,res,fail)
assert.equal((await report()).checkout_started,1)
assert.equal((await report()).checkout_completed,0)
stripe.subscriptions.retrieve=async()=>({metadata:{user_id:id},status:'trialing'})
stripeService.syncSubscription=async()=>{await db.query("insert into subscriptions values ($1,'trialing','sub_fixture')",[id])}
const payload=JSON.stringify({type:'checkout.session.completed',created:Math.floor(Date.now()/1000),data:{object:{mode:'subscription',client_reference_id:id,subscription:'sub_fixture'}}})
const sig=stripe.webhooks.generateTestHeaderString({payload,secret:'fixture_webhook'})
await assert.rejects(stripeService.handleWebhook(Buffer.from(payload),'invalid'))
for(let i=0;i<2;i++)await stripeService.handleWebhook(Buffer.from(payload),sig)
assert.equal((await report()).checkout_completed,1)
assert.equal((await report()).ever_paid,0)
await db.query("insert into billing_payments values ($1,'subscription',39)",[id])
assert.equal((await report()).ever_paid,1)
console.log('PASS checkout controller, signed webhook, invalid signature, retry, payment fixture')
const {smtpController}=await import('../src/controllers/smtp.controller.ts')
const {smtpService}=await import('../src/services/smtp.service.ts')
const {campaignsController}=await import('../src/controllers/campaigns.controller.ts')
const {campaignsService}=await import('../src/services/campaigns.service.ts')
const {sendViaSmtp}=await import('../src/services/email-sender.service.ts')
let received=0
const sink=new SMTPServer({disabledCommands:['STARTTLS'],allowInsecureAuth:true,onAuth:(a:any,_:any,cb:any)=>cb(null,{user:a.username}),onData:(stream:any,_:any,cb:any)=>{stream.on('end',()=>{received++;cb()});stream.resume()}})
await new Promise(r=>sink.listen(0,'127.0.0.1',r))
const send=async(subject:string)=>sendViaSmtp({smtpHost:'127.0.0.1',smtpPort:sink.server.address().port,smtpSecure:false,smtpUser:email,smtpPass:'fixture',from:email,to:email,subject,text:'Local only'})
smtpService.create=async()=>{throw Error('simulated failure')}
await assert.rejects(smtpController.create(req,res,fail))
assert.equal((await report()).inbox_verified,0)
;(smtpService as any).create=async()=>{await send('Connection probe');return {is_verified:true,is_active:true}}
await smtpController.create(req,res,fail)
assert.equal((await report()).inbox_verified,1)
assert.equal((await report()).first_send,0)
campaignsService.launch=async()=>{throw Error('missing steps')}
await assert.rejects(campaignsController.launch(req,res,fail))
assert.equal((await report()).campaign_launched,0)
;(campaignsService as any).launch=async()=>{await db.query("insert into campaigns values ($1,1,null,'scheduled')",[id]);return {status:'scheduled'}}
await campaignsController.launch(req,res,fail)
assert.equal((await report()).campaign_launched,1)
assert.equal((await report()).first_send,0)
await send('Campaign fixture')
assert.equal(received,2)
await db.exec("insert into campaign_activities(campaign_id,activity_type) values (1,'sent'),(1,'sent')")
const final=await report()
assert.equal(final.checkout_and_send,1)
assert.equal(final.first_send,1)
console.log('PASS SMTP loopback probe and message, failed/scheduled launches, duplicate sends',final)
sink.close()
await db.close()
process.exit(0)
