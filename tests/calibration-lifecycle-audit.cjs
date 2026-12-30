'use strict';
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {createBridge}=require('../bridge/server.cjs'),{Printer}=require('../bridge/mqtt.cjs');
const Models=require('../printer-models.js'),M=require('../machine.js'),C=require('../core.js');

const serial='TESTCALIBRATE1',pair={ip:'192.168.240.10',serial,accessCode:'12345678'};
const base={gcode_state:'IDLE',gcode_file:'',subtask_name:'',stg_cur:255,print_error:0,hms:[],home_flag:0,spd_mag:100,sdcard:true,nozzle_temper:25,bed_temper:25,nozzle_target_temper:0,bed_target_temper:0,mc_percent:0,mc_remaining_time:0};
const topic=Buffer.from('device/'+serial+'/report'),header=Buffer.alloc(2);header.writeUInt16BE(topic.length);
const homed=578635159;
async function until(test,ms=4000){
 const deadline=Date.now()+ms;
 while(!test()){if(Date.now()>=deadline)throw Error('Timeout waiting for '+test);await delay(3);}
}
// Exercise the actual MQTT decoder, revisions, completion markers and bridge.
// Only the wire is replaced. No socket, desktop profile or printer is used.
async function fixture({model='a1-mini',initial={},timeoutMs=2200}={}){
 const printer=new Printer({servername:serial}),commands=[],saved=[],spec=Models.get(model);
 const report=patch=>printer.handle(0x30,Buffer.concat([header,topic,Buffer.from(JSON.stringify({print:{command:'push_status',msg:1,...patch}}))]));
 const sim={commands,printer,saved,report,requests:0,onQuery:()=>report({home_flag:homed})};
 printer.connect=async()=>{printer.connected=true;report({msg:0,...base,...initial});};
 const confirm=printer.confirmHoming.bind(printer);
 printer.confirmHoming=async opts=>{
  sim.waiting=true;
  try{return await confirm({...opts,timeoutMs});}finally{sim.waiting=false;}
 };
 printer.publish=async(section,command,fields)=>{
  if(command==='pushall'){
   if(sim.waiting){sim.requests++;sim.onQuery();}
   else if(sim.onRefresh)sim.onRefresh();
   else report({...printer.state,msg:0});
   return {sent:true};
  }
  if(command==='print_speed'){
   assert.equal(fields.param,'2');report({spd_mag:100});return {result:'success'};
  }
  assert.equal(command,'gcode_line');commands.push(fields.param);
  const marker=/M73 P(\d+) R(\d+)/.exec(fields.param);
  const receipt=patch=>report({mc_percent:+marker[1],mc_remaining_time:+marker[2],...patch});
  if(sim.onPacket)sim.onPacket(fields.param,receipt);else receipt();
  return {result:'success'};
 };
 const b=createBridge({printerFactory:()=>printer,saveCalibrationReference:v=>saved.push(structuredClone(v))});
 await b.connect({...pair,model});
 const state=C.initial();state.machine={model,w:spec.w,h:spec.h,plate:'smooth'};
 state.paper={x:0,y:0,w:spec.w,h:spec.h,margin:0};state.safe={x:0,y:0,w:spec.w,h:spec.h};
 state.objects=[{id:'stroke',type:'shape',name:'Test',paths:[[[0,0],[1,1]]],w:20,h:20,x:60,y:70,rotation:0,color:'#000000'}];
 const profile={...M.defaults(state),name:'Calibration test',confirmed:true,downZ:18,upZ:20};
 const settled=async()=>{await until(()=>!b.snapshot().busy);return b.snapshot();};
 const step=async(name,args={})=>{await b.action('wizard/'+name,{id:b.snapshot().wizard?.id,...args});return settled();};
 return Object.assign(sim,{b,state,profile,spec,step,settled,home:()=>step('home',{bare:true}),
  moves:()=>commands.filter(c=>/\bG1 /.test(c)),homes:()=>commands.filter(c=>/\bG28\b/.test(c))});
}
async function check(name,settings,fn){
 const f=await fixture(settings);
 try{await fn(f);console.log('PASS '+name);}finally{await f.b.close();}
}
async function adjust(f){
 assert.equal((await f.home()).wizard.phase,'install');
 await f.step('installed',{installed:true});
}
async function complete(f){
 await adjust(f);await f.step('jog',{delta:-40,continuous:true});
 return f.step('finish',{lift:2,contact:true,profile:f.profile});
}
(async()=>{
 for(const [model,latency] of [['a1-mini',10],['a1',50],['p1s',350],['a1',1100]]){
  await check(model+' waits for split XYZ status '+latency+' ms after M73 without repeating G28',{model},async f=>{
   f.onQuery=()=>{if(f.requests===1){
    f.report({mc_remaining_time:0});f.report({home_flag:3});
    setTimeout(()=>f.report({home_flag:homed}),latency);
   }};
   const pending=f.home();await until(()=>f.waiting);
   assert.equal(f.moves().length,0);assert.equal(f.b.snapshot().position,null);
   const result=await pending;
   assert.equal(result.wizard.phase,'install');assert.deepEqual(result.position,f.spec.park);
   assert.equal(f.homes().length,1);assert.equal(f.moves().length,1);
   if(latency>1000)assert.equal(f.requests,2);
  });
 }
 for(const timing of ['same-packet','before-ack','after-ack']){
  await check('XYZ update '+timing+' is retained from the execution marker even if pushall omits it',{timeoutMs:80},async f=>{
   f.onQuery=()=>f.report({nozzle_temper:30});
   f.onPacket=(code,receipt)=>{
    if(!/G28/.test(code))return receipt();
    receipt(timing==='same-packet'?{home_flag:homed}:{});
    if(timing==='before-ack')f.report({home_flag:homed});
    if(timing==='after-ack')setImmediate(()=>f.report({home_flag:homed}));
   };
   const s=await f.home();assert.equal(s.wizard.phase,'install');assert.equal(f.moves().length,1);
  });
 }
 await check('An XYZ change before the execution marker cannot authorize parking',{timeoutMs:70},async f=>{
  f.onQuery=()=>f.report({nozzle_temper:30});
  f.onPacket=(code,receipt)=>{if(/G28/.test(code))f.report({home_flag:homed});receipt();};
  const s=await f.home();assert.equal(s.wizard.phase,'error');assert.equal(f.moves().length,0);
 });
 await check('Repeated status query can recover a dropped first reply without replaying movement',{},async f=>{
  f.onQuery=()=>{if(f.requests===2)f.report({home_flag:homed});};
  assert.equal((await f.home()).wizard.phase,'install');assert.equal(f.requests,2);assert.equal(f.homes().length,1);
 });
 for(const patch of [{nozzle_temper:31},{home_flag:0},{home_flag:3},{home_flag:-1},{home_flag:'7'}]){
  await check('A cached XYZ and '+JSON.stringify(patch)+' cannot authorize parking',{initial:{home_flag:homed},timeoutMs:65},async f=>{
   const listeners=f.printer.listenerCount('update'),failures=f.printer.listenerCount('failure');
   f.onQuery=()=>f.report(patch);
   const result=await f.home();assert.equal(result.wizard.phase,'error');assert.match(result.wizard.message,/本次 XYZ/);
   assert.equal(result.position,null);assert.equal(result.printer.connected,true);
   f.report({home_flag:homed});assert.equal(f.moves().length,0);assert.equal(f.homes().length,1);
   assert.equal(f.printer.listenerCount('update'),listeners);assert.equal(f.printer.listenerCount('failure'),failures);
  });
 }
 for(const patch of [{gcode_state:'RUNNING'},{print_error:42},{hms:[{code:1}]},{nozzle_target_temper:120},{bed_target_temper:60},{spd_mag:166}]){
  await check('Unsafe telemetry during XYZ confirmation aborts parking '+JSON.stringify(patch),{},async f=>{
   f.onQuery=()=>f.report({home_flag:homed,...patch});
   assert.equal((await f.home()).wizard.phase,'error');assert.equal(f.moves().length,0);assert.equal(f.homes().length,1);
  });
 }
 await check('Disconnect during homing cannot be reversed by a late packet',{},async f=>{
  f.onQuery=()=>f.printer.fail(Error('offline'));
  const s=await f.home();assert.equal(s.wizard.phase,'error');assert.equal(s.printer.connected,false);
  f.report({home_flag:homed});assert.equal(f.moves().length,0);assert.equal(f.b.snapshot().position,null);
 });
 await check('Homing confirmation revoked before park is checked again before publishing',{},async f=>{
  f.onQuery=()=>{f.report({home_flag:homed});f.report({home_flag:3});};
  const s=await f.home();assert.equal(s.wizard.phase,'error');assert.equal(f.moves().length,0);
 });
 await check('A missing ACK cannot be replaced by a matching M73 plus XYZ',{},async f=>{
  f.onPacket=(code,receipt)=>{
   if(/G28/.test(code)){receipt({home_flag:homed});throw Error('ACK missing');}
   receipt();
  };
  const s=await f.home();assert.equal(s.wizard.phase,'error');assert.equal(f.homes().length,1);
  assert.equal(f.moves().length,0);assert.equal(s.position,null);
 });
 await check('Stop while waiting for XYZ ignores late good status',{},async f=>{
  f.onQuery=()=>{};const pending=f.home();await until(()=>f.waiting);
  await f.b.action('stop',{});f.report({home_flag:homed});
  const s=await pending;assert.equal(s.wizard.phase,'cancelled');assert.equal(f.moves().length,0);
  assert.equal(s.position,null);assert.equal(s.run.status,'stopped');
 });
 await check('Concurrent refresh cannot replace the post-G28 observation',{},async f=>{
  let first=true,earlier;
  f.onPacket=(code,receipt)=>{
   if(/G28/.test(code)&&first){
    first=false;earlier=f.printer.fresh({force:true,fields:['home_flag']});
    queueMicrotask(()=>{f.report({home_flag:homed});receipt();});
   }else receipt();
  };
  f.onQuery=()=>{};const pending=f.home();await until(()=>f.waiting);await earlier;
  assert.equal(f.moves().length,0);f.report({home_flag:homed});assert.equal((await pending).wizard.phase,'install');
 });
 await check('Preflight cannot be hijacked by reconnection or a second click',{},async f=>{
  f.onRefresh=()=>{};
  const pending=f.home();await until(()=>f.printer.refreshes?.size);
  await assert.rejects(f.b.connect({...pair,model:'a1'}),/进行中/);
  await assert.rejects(f.b.disconnect(),/等待/);await assert.rejects(f.home(),/动作/);
  await f.b.action('stop',{});f.report({...base,msg:0});
  await assert.rejects(pending,/取消/);assert.equal(f.commands.length,0);
 });
 await check('Stop during the final status read suppresses the unsent jog and keeps the previous position',{},async f=>{
  await adjust(f);const count=f.commands.length,original=f.printer.fresh.bind(f.printer);let reads=0;
  f.printer.fresh=async opts=>{
   if(++reads===3)await f.b.action('stop',{});
   return original(opts);
  };
  const result=await f.step('jog',{delta:-40,continuous:true});
  assert.equal(result.wizard.phase,'adjust');assert.equal(result.wizard.progress,0);assert.equal(f.commands.length,count);
  assert.deepEqual(result.position,f.spec.park);
 });
 await check('Stop after a sent step waits for its actual endpoint and skips the rest',{},async f=>{
  await adjust(f);let ack;
  f.onPacket=(code,receipt)=>{ack=receipt;};
  const pending=f.step('jog',{delta:-5});await until(()=>ack);
  await f.b.action('stop',{});assert.equal(f.b.snapshot().busy,true);assert.deepEqual(f.b.snapshot().position,f.spec.park);
  ack();const result=await pending;assert.equal(result.position.z,59);assert.equal(result.wizard.progress,1);
 });
 await check('Install and touch require confirmation, cool tools and legal jog distances',{},async f=>{
  f.onQuery=()=>f.report({home_flag:homed,nozzle_temper:66});
  await f.home();const count=f.commands.length;
  await assert.rejects(f.step('installed',{installed:true}),/50/);
  await assert.rejects(f.step('jog',{delta:-1}),/只能抬高/);
  f.report({nozzle_temper:30});await assert.rejects(f.step('installed',{installed:false}),/装回/);
  await f.step('installed',{installed:true});
  for(const delta of [0,.01,-.03,51,-51,NaN])await assert.rejects(f.step('jog',{delta}),/0.05/);
  await assert.rejects(f.step('finish',{contact:false,lift:2,profile:f.profile}),/轻触/);
  assert.equal(f.commands.length,count);
 });
 await check('Restoring the multiplier in the middle of adjustment preserves the original XYZ session',{},async f=>{
  await adjust(f);const s=f.b.snapshot(),count=f.commands.length;
  f.report({spd_mag:166});
  await assert.rejects(f.step('jog',{delta:-.05}),/倍率/);
  await assert.rejects(f.step('finish',{lift:2,contact:true,profile:f.profile}),/倍率/);
  const restored=await f.b.action('speed/normal',{});
  assert.equal(restored.wizard.id,s.wizard.id);assert.deepEqual(restored.position,s.position);
  assert.equal(restored.printer.state.spd_mag,100);assert.equal(f.commands.length,count);
  assert.equal((await f.step('jog',{delta:-.05})).position.z,s.position.z-.05);assert.equal(f.homes().length,1);
 });
 await check('Malformed home status after a successful measurement revokes only the position',{},async f=>{
  await complete(f);f.report({home_flag:-1});
  assert.equal(f.b.snapshot().position,null);assert.equal(f.b.snapshot().motionReference.ready,false);
  assert.equal(f.b.snapshot().calibrationReference.downZ,20);assert.throws(()=>f.printer.idle({homed:true}),/homing/);
 });
 await check('Stop during final lift does not commit a new height even if the lift finishes',{},async f=>{
  const first=await complete(f);await f.step('refine',{unchanged:true,profile:first.wizard.profile});
  await f.step('jog',{delta:-.05});
  let ack;f.onPacket=(code,receipt)=>{ack=receipt;};
  const pending=f.step('finish',{lift:2,contact:true,profile:f.profile});
  await until(()=>ack);await f.b.action('stop',{});ack();
  const s=await pending;assert.equal(s.wizard.phase,'cancelled');assert.equal(s.calibrationReference.downZ,20);
  assert.deepEqual(s.position,f.spec.park);assert.equal(s.motionReference.ready,false);
 });
 await check('Refining away from standby raises first and returns to the saved XY without overwriting the contact point',{},async f=>{
  const first=await complete(f),park=first.wizard.returnTo;
  const point={x:park.x-20,y:park.y+12,z:first.wizard.profile.downZ};
  const preset={version:2,id:'preset_remote',serial,profile:first.wizard.profile,name:'Remote',calibrationPoint:point,returnTo:park};
  const selected=await f.step('activate-preset',{unchanged:true,preset});
  const arrived=await f.step('refine',{unchanged:true,profile:selected.wizard.profile});
  assert.deepEqual(arrived.position,point);const before=f.moves().length;
  const end=await f.step('finish',{lift:2,contact:true,profile:selected.wizard.profile});
  assert.deepEqual(end.position,park);assert.deepEqual(end.wizard.returnTo,park);assert.deepEqual(end.wizard.calibrationPoint,point);
  const back=f.moves().slice(before);assert.equal(back.length,2);assert.match(back[0],/G1 Z60/);assert.match(back[1],/G1 X100/);
 });
 await check('Continuous descent, fine adjustment, return, edit and undo, two consecutive drawing jobs',{},async f=>{
  let s=await complete(f);assert.equal(s.wizard.phase,'complete');assert.deepEqual(s.position,f.spec.park);
  assert.equal(f.moves().filter(c=>/G1 Z20\.000/.test(c)).length,1);
  s=await f.step('refine',{unchanged:true,profile:s.wizard.profile});
  assert.equal(s.position.z,20);assert.equal(s.wizard.phase,'adjust');
  s=await f.step('jog',{delta:-.05});assert.equal(s.position.z,19.95);
  s=await f.step('finish',{lift:2,contact:true,profile:f.profile});
  assert.equal(f.saved.at(-1).profile.downZ,19.95);assert.deepEqual(s.position,f.spec.park);
  const count=f.commands.length,change={revision:0,delta:.05,profile:s.wizard.profile};
  s=await f.step('offset-height',change);assert.equal(s.wizard.contact.downZ,20);
  await assert.rejects(f.step('offset-height',change),/重复/);
  s=await f.step('offset-height',{revision:1,undo:true,profile:s.wizard.profile});assert.equal(s.wizard.contact.downZ,19.95);
  assert.equal(f.commands.length,count);
  for(let i=0;i<2;i++){
   const prepared=await f.b.action('prepare',{state:f.state,profile:s.wizard.profile,position:s.position});
   await f.b.action('start',{id:prepared.prepared.id,sha256:prepared.prepared.sha256,observedStart:true,clearRoute:true});
   s=await f.settled();assert.deepEqual(s.position,f.spec.park);assert.equal(s.motionReference.ready,true);
  }
  assert.equal(f.homes().length,1);
 });
 await check('Recalibration failure preserves the measured reference, which can be reused after confirmed homing',{timeoutMs:70},async f=>{
  await complete(f);await f.step('new',{recalibrate:true});f.onQuery=()=>f.report({home_flag:0});
  let s=await f.home();assert.equal(s.wizard.phase,'error');assert.equal(s.calibrationReference.downZ,20);
  assert.equal(s.position,null);assert.equal(s.motionReference.ready,false);
  f.onQuery=()=>f.report({home_flag:homed});s=await f.home();const count=f.commands.length;
  s=await f.step('reuse-height',{installed:true,unchanged:true,profile:f.profile});
  assert.equal(s.wizard.phase,'complete');assert.equal(s.wizard.profile.downZ,20);assert.equal(f.commands.length,count);
  await f.step('new');assert.equal(f.b.snapshot().calibrationReference,null);
 });
})().catch(e=>{console.error(e);process.exitCode=1;});
