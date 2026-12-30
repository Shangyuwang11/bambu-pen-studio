'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chooseProfileDirectory}=require('../desktop/profile-directory.cjs');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'pen-profile-audit-')),checks=[];
function fixture(name){const home=path.join(root,name),appData=path.join(home,'AppData','Roaming'),legacy=path.join(appData,'A1 Pen Studio'),pack=path.join(home,'AppData','Local','Packages','OpenAI.Codex_test','LocalCache','Roaming','A1 Pen Studio');fs.mkdirSync(legacy,{recursive:true});fs.mkdirSync(pack,{recursive:true});return {home,appData,legacy,pack};}
function write(dir,name,value){fs.writeFileSync(path.join(dir,name),JSON.stringify(value));}
const work={state:{objects:[{type:'text',text:'preserve me'}]},profile:{name:'pen'},library:[{name:'saved pen',downZ:17.5}],presets:[{name:'position'}]};
const pair={ip:'192.168.1.2',serial:'FAKE12345678901',encrypted:'fake-encrypted-fixture'};
function check(name,fn){fn();checks.push(name);console.log('PASS '+name);}
check('User launch discovers a populated redirected profile beside an empty real profile and preserves its encryption key',()=>{
 const f=fixture('redirected');write(f.legacy,'workspace.json',{state:{objects:[]},library:[],presets:[]});write(f.pack,'workspace.json',work);write(f.pack,'printer.enc.json',pair);write(f.pack,'Local State',{os_crypt:{encrypted_key:'fixture-key'}});write(f.pack,'connection-preferences.json',{version:1,enabled:true});
 const r=chooseProfileDirectory(f);assert.equal(r.directory,path.join(f.home,'.a1-pen-studio'));assert.equal(r.migrated,true);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.directory,'workspace.json'))),work);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.directory,'printer.enc.json'))),pair);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.directory,'Local State'))),{os_crypt:{encrypted_key:'fixture-key'}});assert.equal(fs.existsSync(path.join(r.directory,'migration-backups','1','workspace.json')),true);assert.equal(fs.existsSync(path.join(f.pack,'printer.enc.json')),true);
 const second=chooseProfileDirectory({...f,appData:path.dirname(f.pack)});assert.equal(second.directory,r.directory);assert.equal(second.migrated,false);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second.directory,'workspace.json'))),work);
});
check('Existing shared settings remain authoritative across version changes and legacy changes',()=>{const f=fixture('stable');write(f.legacy,'workspace.json',work);const r=chooseProfileDirectory(f);write(r.directory,'workspace.json',{...work,activePreset:'new'});write(f.pack,'workspace.json',{...work,activePreset:'old'});chooseProfileDirectory(f);assert.equal(JSON.parse(fs.readFileSync(path.join(r.directory,'workspace.json'))).activePreset,'new');});
check('An explicit newer forget record prevents restoration of an older redirected printer',()=>{const f=fixture('forgot');write(f.pack,'printer.enc.json',pair);fs.utimesSync(path.join(f.pack,'printer.enc.json'),new Date(1000),new Date(1000));write(f.legacy,'pairing-disabled.json',{disabled:true});const r=chooseProfileDirectory(f);assert.equal(fs.existsSync(path.join(r.directory,'printer.enc.json')),false);assert.equal(JSON.parse(fs.readFileSync(path.join(r.directory,'pairing-disabled.json'))).disabled,true);});
check('A fresh installation creates its fixed profile once and does not import another profile later',()=>{const f=fixture('fresh');const r=chooseProfileDirectory(f);write(f.pack,'printer.enc.json',pair);assert.equal(chooseProfileDirectory(f).migrated,false);assert.equal(fs.existsSync(path.join(r.directory,'printer.enc.json')),false);});
check('Test profiles never scan or migrate real profile locations',()=>{const testDirectory=path.join(root,'isolated');const r=chooseProfileDirectory({home:'invalid-home',appData:'invalid-appdata',testDirectory});assert.equal(r.directory,testDirectory);assert.equal(r.isolated,true);assert.equal(fs.existsSync(testDirectory),false);});
check('Unreadable legacy data fails visibly without overwriting the original or creating a blank active profile',()=>{const f=fixture('broken');fs.writeFileSync(path.join(f.legacy,'workspace.json'),'{broken');assert.throws(()=>chooseProfileDirectory(f));assert.equal(fs.existsSync(path.join(f.home,'.a1-pen-studio')),false);assert.equal(fs.readFileSync(path.join(f.legacy,'workspace.json'),'utf8'),'{broken');});
const {loadWorkspace,validateWork}=require('../desktop/workspace.cjs');
const C=require('../core.js'),M=require('../machine.js'),P=require('../position-presets.js');
const state=C.initial(),profile={...M.defaults(state),downZ:20,upZ:22},preset=P.legacy(profile);
const backing={machine:state.machine,base:state.paper,paths:[[[1,2],[3,4]]],spacing:10,width:.5};
const full={state,profile,library:[profile],activePreset:preset.id,presets:[preset],penLibraryVersion:2,backings:[backing]};
function recover(name,value){
 const file=path.join(root,name+'.json'),raw=typeof value==='string'?value:JSON.stringify(value);
 fs.writeFileSync(file,raw);
 const restored=loadWorkspace(file);
 assert.equal(fs.readFileSync(file,'utf8'),raw);assert.equal(fs.readFileSync(restored.backup,'utf8'),raw);
 if(restored.data)validateWork(restored.data);
 return restored;
}
check('One malformed entry does not discard artwork, other presets or fixed backing plates',()=>{
 const broken={...full,state:{...state,backing:{}},presets:[null,preset],library:[null,profile],backings:[backing,null]};
 const {data,issues}=recover('lists',broken);
 assert.deepEqual(issues.sort(),['backings','library','presets']);
 assert.deepEqual(data,validateWork(full));
 assert.throws(()=>validateWork(broken));assert.throws(()=>validateWork({...full,presets:[null,preset]}));
});
check('Missing or damaged profile never becomes a confirmed calibration on recovery',()=>{
 const {data}=recover('invalid-profile',{...full,profile:null});assert.deepEqual(data.state,C.validateProject(state));
 assert.equal(data.presets[0].id,preset.id);assert.equal(data.activePreset,'');assert.equal(data.profile.confirmed,false);
 const {data:other}=recover('damaged-artwork',{...full,state:{objects:['broken']}});
 assert.equal(other.presets.length,1);assert.equal(other.activePreset,'');assert.equal(other.state.objects.length,0);
});
check('Invalid JSON has an exact backup, while an intact project makes no extra files',()=>{
 assert.equal(recover('malformed','{broken').data,null);
 const file=path.join(root,'complete.json');fs.writeFileSync(file,JSON.stringify(full));
 const r=loadWorkspace(file);assert.deepEqual(r.data,validateWork(full));assert.equal(r.backup,undefined);
});
fs.writeFileSync(path.resolve(__dirname,'../../profile-directory-results.json'),JSON.stringify({at:new Date().toISOString(),checks,realPrinterUsed:false},null,2));
