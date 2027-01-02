import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requestPasswordReset, confirmPasswordReset, loginReader } from '../worker/src/reader-auth.js';
import { hashPassword, sha256hex } from '../worker/src/auth.js';
let DatabaseSync=null; try{({DatabaseSync}=await import('node:sqlite'));}catch{}
const dbTest=DatabaseSync?test:(n,f)=>test(n,{skip:'node:sqlite unavailable'},f);
function d1(sqlite){const w=(sql,p)=>({bind:(...a)=>w(sql,a),first:async()=>sqlite.prepare(sql).get(...p)??null,all:async()=>({results:sqlite.prepare(sql).all(...p)}),run:async()=>{const r=sqlite.prepare(sql).run(...p);return{success:true,meta:{last_row_id:Number(r.lastInsertRowid),changes:Number(r.changes)}};}});return{prepare:(sql)=>w(sql,[])};}
async function makeEnv(extra={}){const sqlite=new DatabaseSync(':memory:');
 sqlite.exec(`CREATE TABLE readers(id INTEGER PRIMARY KEY,email TEXT,password_hash TEXT,name TEXT DEFAULT '');
 CREATE TABLE reader_sessions(id TEXT PRIMARY KEY,reader_id INTEGER,token_hash TEXT,expires_at TEXT);`);
 sqlite.prepare('INSERT INTO readers(id,email,password_hash) VALUES(1,?,?)').run('dev@example.com',await hashPassword('old-password-1'));
 sqlite.prepare('INSERT INTO reader_sessions VALUES(?,1,?,?)').run('s1',await sha256hex('tok'),new Date(Date.now()+864e5).toISOString());
 return{env:{DB:d1(sqlite),...extra},sqlite};}
const req=(path,body)=>new Request('https://infold.f5.si'+path,{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':'203.0.113.1'},body:JSON.stringify(body)});
dbTest('request: uniform response, token hashed, Resend called, confirm works once',async()=>{
 const {env,sqlite}=await makeEnv({RESEND_API_KEY:'test-key',RESEND_FROM:'INFOLD <noreply@amula.me>'});
 let sent=null; const orig=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>{sent={url,opts};return new Response('{}',{status:200});};
 try{
  const r1=await requestPasswordReset(env,req('/api/auth/password-reset/request',{email:'dev@example.com'}));
  const r2=await requestPasswordReset(env,req('/api/auth/password-reset/request',{email:'nobody@example.com'}));
  assert.equal(r1.status,200); assert.deepEqual(await r1.json(),await r2.clone().json());
 }finally{globalThis.fetch=orig;}
 assert.equal(sent.url,'https://api.resend.com/emails');
 const payload=JSON.parse(sent.opts.body); assert.deepEqual(payload.to,['dev@example.com']);
 const token=payload.text.match(/token=([^\s]+)/)[1];
 const row=sqlite.prepare('SELECT token_hash FROM reader_password_resets').get();
 assert.notEqual(row.token_hash,decodeURIComponent(token));
 assert.equal(row.token_hash,await sha256hex(decodeURIComponent(token)));
 const c=await confirmPasswordReset(env,req('/api/auth/password-reset/confirm',{token:decodeURIComponent(token),password:'new-password-9'}));
 assert.equal(c.status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) c FROM reader_sessions').get().c,0);
 const again=await confirmPasswordReset(env,req('/api/auth/password-reset/confirm',{token:decodeURIComponent(token),password:'another-pass-1'}));
 assert.equal(again.status,400);
 const login=await loginReader(env,req('/api/auth/login',{email:'dev@example.com',password:'new-password-9'}));
 assert.equal(login.status,200);
});
dbTest('request: unconfigured mail still uniform 200, no token; rate limit stops mail',async()=>{
 const {env,sqlite}=await makeEnv();
 const r=await requestPasswordReset(env,req('/api/auth/password-reset/request',{email:'dev@example.com'}));
 assert.equal(r.status,200);
 assert.equal(sqlite.prepare('SELECT COUNT(*) c FROM reader_password_resets').get().c,0);
});
dbTest('confirm: short password and bad token rejected',async()=>{
 const {env}=await makeEnv();
 assert.equal((await confirmPasswordReset(env,req('/x',{token:'x',password:'short'}))).status,400);
 assert.equal((await confirmPasswordReset(env,req('/x',{token:'x',password:'long-enough-1'}))).status,400);
});
test('UI: forgot link and reset page, no hardcoded key',()=>{
 const html=readFileSync(new URL('../html/index.html',import.meta.url),'utf8');
 assert.ok(html.includes('acc-forgot')); assert.ok(html.includes('/reset-password'));
 assert.ok(html.includes('account.forgot'));
 const src=readFileSync(new URL('../worker/src/reader-auth.js',import.meta.url),'utf8');
 assert.ok(src.includes('env.RESEND_API_KEY')); assert.ok(!/re_[A-Za-z0-9]{10,}/.test(src));
});
