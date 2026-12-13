import {createHash} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';

// This repository owns its publication list. New public files require an explicit review.
const host='jc.csi.run';
const root='public';
const files=['index.html','_headers','robots.txt','llms.txt','sitemap.xml'];
const config={name:'jc',compatibilityDate:'2026-11-01',triggers:[{type:'fetch',pattern:host+'/*',zone:'csi.run'}],workersDev:false,previewUrls:false};
const extraPolicy={
  'script-src':['https://static.cloudflareinsights.com'],
  'style-src':['https://fonts.googleapis.com'],
  'font-src':['https://fonts.gstatic.com'],
  'connect-src':["'self'",'https://cloudflareinsights.com','http://127.0.0.1:*/health','http://127.0.0.1:*/props']
};

const origin='https://'+host+'/';
const output='.cloudflare/output/v0', worker='workers/default/', assets=worker+'assets/';
const pages=files.filter(f=>f.endsWith('.html'));
const urlFor=f=>origin+f.replace(/^index\.html$/,'').replace(/\.html$/,'');
const digest=data=>createHash('sha256').update(data).digest('base64');
function requireCheck(ok,reason){ if(!ok)throw new Error(reason) }
function regular(path){
  let current='.';
  for(const part of relative('.',path).split(sep)){
    current=join(current,part);
    if(existsSync(current))requireCheck(!lstatSync(current).isSymbolicLink(),'Linked path in build: '+current)
  }
}
function assertFiles(dir,expected){
  regular(dir);
  if(!existsSync(dir))return;
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    const name=entry.name;
    if(entry.isDirectory()){
      const sub=expected.filter(f=>f.startsWith(name+'/')).map(f=>f.slice(name.length+1));
      requireCheck(sub.length,'Unexpected directory: '+name);
      assertFiles(join(dir,name),sub);
    }else requireCheck(entry.isFile()&&expected.includes(name),'Unexpected build file: '+name);
  }
}
const signatures=[
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr]_|github_pat_|sk_live_|sk-proj-|xox[baprs]-|hf_)[A-Za-z0-9_-]{20,}/,
  /(?:authorization\s*:\s*bearer\s+|(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|cloudflare_api_token)["']?\s*[:=]\s*["']?)[\w.+/=-]{12,}/i,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/i
];
export function validate(data){
  requireCheck(data.size===files.length&&files.every(f=>data.has(f)),'Public asset list changed');
  const text=f=>data.get(f).toString('utf8').replace(/\r\n?/g,'\n');
  for(const file of files){
    requireCheck(data.get(file).length>0,'Empty file: '+file);
    const content=text(file);
    requireCheck(!signatures.some(re=>re.test(content)),'Possible credential in '+file);
  }
  const rules=text('_headers').trim().split('\n');
  requireCheck(rules.shift()==='/*'&&rules.every(s=>s.length<=2000),'Invalid header scope or length');
  const headers=new Map();
  for(const line of rules){
    if(!line.startsWith('  '))break;
    const i=line.indexOf(':');
    requireCheck(i>2,'Malformed header');
    const key=line.slice(2,i).toLowerCase();
    requireCheck(!headers.has(key),'Duplicate header: '+key);
    headers.set(key,line.slice(i+1).trim());
  }
  const required={
    'x-frame-options':'DENY','x-content-type-options':'nosniff',
    'cross-origin-opener-policy':'same-origin','cross-origin-resource-policy':'same-origin',
    'strict-transport-security':'max-age=31536000',
    'referrer-policy':'no-referrer'
  };
  for(const [name,value] of Object.entries(required))requireCheck(headers.get(name)===value,'Check '+name);
  const denied=headers.get('permissions-policy')?.split(/,\s*/);
  for(const feature of ['camera','microphone','geolocation','usb','display-capture','payment'])
    requireCheck(denied?.includes(feature+'=()'),'Check permissions for '+feature);

  const policy={
    'default-src':["'none'"],'object-src':["'none'"],'base-uri':["'none'"],
    'frame-ancestors':["'none'"],'form-action':["'none'"],
    'script-src':["'self'",'https://static.cloudflareinsights.com'],'style-src':["'self'"],
    'img-src':["'self'",'data:'],'connect-src':["'self'",'https://cloudflareinsights.com'],...extraPolicy
  };
  const directives=new Map();
  for(const row of (headers.get('content-security-policy')||'').split(';')){
    const [name,...values]=row.trim().split(/\s+/);
    if(!name)continue;
    requireCheck(Object.hasOwn(policy,name)&&!directives.has(name),'Unreviewed CSP directive: '+name);
    directives.set(name,values)
  }
  for(const [name,allowed] of Object.entries(policy)){
    const values=directives.get(name);
    requireCheck(values&&allowed.every(s=>values.includes(s))&&values.every(s=>allowed.includes(s)||
      (['style-src','script-src'].includes(name)&&/^'sha256-[A-Za-z0-9+/]{43}='$/.test(s))),'Unapproved or missing CSP source in '+name)
  }
  for(const f of pages){
    const html=text(f),url=urlFor(f);
    requireCheck(/<title>[^<]+<\/title>/i.test(html)&&/<meta name="description" content="[^"]+"/i.test(html)
      &&html.includes('rel="canonical" href="'+url+'"')&&html.includes('property="og:url" content="'+url+'"')
      &&!/<meta[^>]+noindex/i.test(html),'Invalid search metadata: '+f);
    const json=html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    let schema;
    try{schema=JSON.parse(json?.[1])}catch{}
    requireCheck(schema?.url===url&&schema['@type'],'Invalid structured data: '+f);
    for(const [,tag,attrs,body] of html.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi)){
      if(/\btype="application\/(?:ld\+)?json"/i.test(attrs))continue;
      const src=attrs.match(/\bsrc="([^"]+)"/i);
      if(src){
        const u=new URL(src[1],url);
        requireCheck(u.origin+'/'===origin&&files.includes(u.pathname.slice(1)),'Unexpected script in '+f)
      }else if(body.trim()){
        requireCheck(directives.get(tag+'-src').includes("'sha256-"+digest(body)+"'"),'Inline '+tag+' blocked by CSP in '+f)
      }
    }
  }
  const urls=[...text('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]);
  requireCheck(urls.length===pages.length&&pages.every(f=>urls.includes(urlFor(f))),'Sitemap differs from public pages');
  requireCheck(text('robots.txt').split('\n').includes('Sitemap: '+origin+'sitemap.xml')&&!/^Disallow:\s*\/\s*$/im.test(text('robots.txt')),'Check robots.txt');
  requireCheck(text('llms.txt').startsWith('# ')&&text('llms.txt').includes(origin),'Invalid llms.txt');
  requireCheck(text('index.html').includes('<script type="application/json" id="profile">null</script>'),'Private profile in public page');
  return headers;
}

const configFiles=new Map([
  ['config.json',JSON.stringify({buildContext:{isPreview:false}})],
  [worker+'worker.config.json',JSON.stringify(config)]
]);
function checkOutput(){
  assertFiles(output,[...configFiles.keys(),...files.map(f=>assets+f)]);
}
export function prepare(){
  if(root!=='.')assertFiles(root,files);
  const data=new Map(files.map(f=>{
    const path=join(root,f);regular(path);return [f,readFileSync(path)]
  }));
  validate(data);checkOutput();
  for(const [name,bytes] of [...configFiles,...[...data].map(([f,v])=>[assets+f,v])]){
    const file=join(output,name);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes)
  }
  checkOutput();
  console.log('Preflight passed for '+host+' ('+pages.length+' pages, '+files.length+' approved files).');
}

async function checkLive(){
  checkOutput();
  for(const [name,expected] of configFiles)requireCheck(readFileSync(join(output,name),'utf8')===expected,'Worker configuration changed');
  const data=new Map(files.map(f=>[f,readFileSync(join(output,assets,f))]));
  const headers=validate(data);
  const request=url=>fetch(url,{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(12000)});
  const redirect=await request('http://'+host+'/');
  requireCheck([301,308].includes(redirect.status)&&redirect.headers.get('location')===origin,'HTTPS redirect missing');
  await redirect.body?.cancel();
  const queue=files.filter(f=>f!=='_headers');
  async function checkNext(){
    while(queue.length){
      const f=queue.shift(),r=await request(urlFor(f));
      requireCheck(r.status===200,'HTTP '+r.status+' for '+f);
      for(const [name,value] of headers)requireCheck(r.headers.get(name)===value,'Live '+name+' mismatch on '+f);

      const bytes=Buffer.from(await r.arrayBuffer());
      requireCheck(bytes.equals(data.get(f)),'Live content differs for '+f);
    }
  }
  await Promise.all(Array.from({length:4},checkNext));
  console.log('Live HTTPS, security headers and '+(files.length-1)+' public files verified on '+host);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  requireCheck(process.argv[2]==='verify','Expected verify');
  for(const delay of [0,2000,5000]){
    if(delay)await wait(delay);
    try{await checkLive();break}
    catch(e){
      if(delay===5000)throw new Error('Live verification failed. The deployed version may already be serving. '+e.message);
      console.warn('Retrying live verification: '+e.message)
    }
  }
}
