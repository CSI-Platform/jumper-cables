import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {validate} from './release.mjs';

const root='.cloudflare/output/v0/workers/default/assets/';
const files=new Map(readdirSync(root,{recursive:true,withFileTypes:true})
  .filter(x=>x.isFile()).map(x=>{
    const path=join(x.parentPath,x.name);
    return [path.replaceAll('\\','/').slice(root.length),readFileSync(path)]
  }));

test('current package passes',()=>validate(files));
test('block private files',()=>{
  const bad=new Map(files).set('.env',Buffer.from('dummy'));
  assert.throws(()=>validate(bad),/asset list/)
});
test('block credential-like content in an allowed file',()=>{
  const bad=new Map(files).set('llms.txt',Buffer.from('API_KEY='+'x'.repeat(30)));
  assert.throws(()=>validate(bad),/credential/)
});
test('block weak script policies',()=>{
  const bad=new Map(files).set('_headers',files.get('_headers').toString().replace('script-src ',"script-src 'unsafe-inline' "));
  assert.throws(()=>validate(bad),/CSP/)
});
test('block a missing canonical tag or sitemap',()=>{
  const bad=new Map(files).set('index.html',files.get('index.html').toString().replace('rel="canonical"',''));
  assert.throws(()=>validate(bad),/metadata/);
  assert.throws(()=>validate(new Map(files).set('sitemap.xml','<urlset/>')),/Sitemap/)
});
test('reject a private profile in the generated page',()=>{
  const bad=new Map(files).set('index.html',files.get('index.html').toString().replace('id="profile">null','id="profile">{}'));
  assert.throws(()=>validate(bad),/Private profile/)
});
