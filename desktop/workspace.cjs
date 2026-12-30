'use strict';
const fs=require('node:fs');
const C=require('../core.js'),M=require('../machine.js');
const Backing=require('../backing.js'),Presets=require('../position-presets.js');
const maxBytes=32*1024*1024;
function checkSize(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Buffer.byteLength(JSON.stringify(value))>maxBytes)throw Error('作品备份过大或无效');
}
// Only startup may salvage individual entries. Explicit imports and saves
// must report invalid input instead of replacing the last good workspace.
function validateWork(value,issues=null){
 checkSize(value);
 function read(key,parse,fallback){
  try{return parse();}catch(e){if(!issues)throw e;issues.push(key);return fallback;}
 }
 function entries(key,limit,validate){
  const list=value[key]??[];
  if(!Array.isArray(list))return read(key,()=>{throw Error('作品备份的配置列表无效');},[]);
  if(list.length>limit&&!issues)throw Error('作品备份的配置数量超出限制');
  const result=[];
  for(const item of list){
   if(result.length===limit){issues.push(key);break;}
   const valid=read(key,()=>validate(item),null);
   if(valid)result.push(valid);
  }
  return result;
 }
 let artwork=value.state;
 if(issues&&artwork&&typeof artwork==='object'){
  // A fixed backing is only a visual guide. Do not discard a valid drawing
  // if the embedded copy of that guide is damaged.
  if(artwork.backing!==undefined){
   const backing=read('backings',()=>Backing.validate(artwork.backing),null);
   if(!backing){artwork={...artwork};delete artwork.backing;}
  }
 }
 const state=read('state',()=>C.validateProject(artwork),null);
 // Keep calibration data available even if the drawing itself is unreadable.
 const project=state||{...C.initial(),objects:[]};
 const profile=read('profile',()=>M.validateProfile(value.profile),null);
 const presets=entries('presets',40,Presets.validate);
 const active=presets.find(p=>p.id===value.activePreset);
 return {
  state:project,profile:profile||M.defaults(project),activePreset:state&&profile&&active?active.id:'',
  penLibraryVersion:value.penLibraryVersion===2?2:1,
  backings:entries('backings',12,Backing.validate),
  library:entries('library',100,M.validateProfile),presets
 };
}
function loadWorkspace(file){
 const issues=[];
 let data=null;
 try{
  if(fs.statSync(file).size>maxBytes)throw Error('作品备份过大或无效');
  const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
  data=validateWork(parsed,issues);
 }catch(e){if(e.code==='ENOENT')return {data:null};issues.push('workspace');}
 if(!issues.length)return {data};
 // Do not start autosave if the original cannot be preserved.
 const backup=file+'.unreadable-'+Date.now()+'.json';
 fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);
 return {data,backup,issues:[...new Set(issues)]};
}
module.exports={validateWork,loadWorkspace};
