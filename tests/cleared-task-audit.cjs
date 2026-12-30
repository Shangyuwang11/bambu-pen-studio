'use strict';
const assert=require('assert/strict'),fs=require('fs'),path=require('path'),{EventEmitter}=require('events');
const Policy=require('../bridge/printer-policy.cjs'),{Printer}=require('../bridge/mqtt.cjs'),{createBridge}=require('../bridge/server.cjs');
const checks=[],serial='TESTSERIAL00',filename='a1pen_1234567890abcdef12345678.gcode.3mf';
const observed={gcode_state:'FAILED',gcode_file:'',subtask_name:'',stg_cur:255,print_error:0,hms:[],home_flag:578635152,spd_mag:100,sdcard:true,nozzle_temper:28.5,bed_temper:28.3,nozzle_target_temper:0,bed_target_temper:0,mc_percent:0,mc_remaining_time:40};
class Fake extends EventEmitter{
 constructor(){super();this.connected=true;this.full=true;this.ageMs=0;this.state={...observed};this.commands=[];this.version=[{name:'esp32',hw_ver:'AP05',project_name:'N1'}];}
 async connect(){}
 async confirmHoming(){return (this.state.home_flag&7)===7;}
 async fresh(){return this.snapshot();}close(){this.connected=false;}
 snapshot(){return{connected:this.connected,full:this.full,ageMs:this.ageMs,state:{...this.state}};}
 idle(o){return Printer.prototype.idle.call(this,o);}report(s){Object.assign(this.state,s);this.emit('update');}
 async publish(section,command,fields){this.commands.push({section,command,...fields});if(command==='gcode_line'){if(/G28/.test(fields.param))this.state.home_flag=578635159;const marker=/M73 P(\d+) R(\d+)/.exec(fields.param);if(marker)setTimeout(()=>{if(this.state.gcode_state!=='FAILED')this.state.mc_percent=+marker[1];this.state.mc_remaining_time=+marker[2];this.emit('message',{print:{command:'push_status',mc_percent:this.state.mc_percent,mc_remaining_time:+marker[2]}});this.emit('update');},1);}return{result:'success'};}
}
async function check(name,fn){await fn();checks.push({name,pass:true});console.log('PASS '+name);}
let browser,b;
(async()=>{try{
 await check('Exact observed cleared FAILED report is available without inferring XYZ or using remaining minutes',()=>{const p=new Fake();assert.equal(Policy.taskIdle(p.state),true);assert.doesNotThrow(()=>p.idle({homed:false}));assert.throws(()=>p.idle({homed:true}),/homing/);assert.deepEqual(p.commands,[]);});
 await check('Active, paused, unknown, uncleared, incomplete, faulted and stale reports remain blocked',()=>{for(const patch of [{gcode_state:'RUNNING'},{gcode_state:'PAUSE'},{gcode_state:'PREPARE'},{gcode_state:'SLICING'},{gcode_state:'UNKNOWN'},{gcode_file:'other.3mf'},{subtask_name:'other'},{gcode_file:undefined},{subtask_name:undefined},{stg_cur:undefined},{stg_cur:4},{print_error:42},{print_error:undefined},{hms:undefined},{hms:[{code:1}]}]){const p=new Fake();p.report(patch);assert.throws(()=>p.idle(),JSON.stringify(patch));assert.deepEqual(p.commands,[]);}for(const patch of [{connected:false},{full:false},{ageMs:10001}]){const p=new Fake();Object.assign(p,patch);assert.throws(()=>p.idle());}});
 const p=new Fake();b=createBridge({printerFactory:()=>p,loadFileJob:()=>({version:1,filename,serial,phase:'failed',uploaded:true,executionObserved:true,lastPrintError:50348044,message:'打印机报告任务故障，请查看机身屏幕'})});await b.connect({ip:'192.168.240.10',serial,accessCode:'12345678',model:'a1-mini'});await b.listen(0);
 await check('Reconnected failed history no longer reports machine busy or a cleared fault; coordinates remain unknown',()=>{const s=b.snapshot();assert.equal(s.busy,false);assert.equal(s.motionReference.blockedReason,'homing_required');assert.equal(s.motionReference.faulted,false);assert.equal(s.position,null);assert.equal(s.motionReference.canRecoverStopped,false);assert.equal(s.fileTask.lastPrintError,0);assert.equal(s.fileTask.previousPrintError,50348044);assert.match(s.fileTask.message,/当前机器已空闲/);assert.deepEqual(p.commands,[]);});
 const {chromium}=require(process.env.A1_PEN_PLAYWRIGHT||'playwright');browser=await chromium.launch({...(process.env.A1_PEN_BROWSER?{executablePath:process.env.A1_PEN_BROWSER}:{}),headless:true});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(b.origin);await page.waitForFunction(()=>document.documentElement.dataset.uiBoot==='ready');await page.locator('#stepCalibration').click();
 await check('Actual calibration UI needs only the paper/pen removal checkbox when the failed task has cleared',async()=>{await page.evaluate(s=>PenConnection.show(s),b.snapshot());assert.equal(await page.locator('#calHome').isDisabled(),true);assert.match(await page.locator('#calHome').getAttribute('title'),/纸笔/);await page.locator('#calBare').check();assert.equal(await page.locator('#calHome').isDisabled(),false);assert.match(await page.locator('#calPageStatus').textContent(),/可以开始/);assert.deepEqual(p.commands,[]);});
 await check('Live running/pause/fault reports disable the same UI, and refresh restores it after clearing',async()=>{for(const patch of [{gcode_state:'RUNNING'},{gcode_state:'PAUSE'},{print_error:42},{hms:[{code:1}]}]){p.report({...observed,...patch});await page.evaluate(s=>PenConnection.show(s),b.snapshot());assert.equal(await page.locator('#calHome').isDisabled(),true);}p.report(observed);await page.locator('#calRefreshStatus').click();await page.waitForFunction(()=>!document.getElementById('calHome').disabled);assert.deepEqual(p.commands,[]);});
 await check('Informational HMS does not contradict backend and incorrectly disable calibration',async()=>{p.report({hms:[{code:4<<16}]});await page.evaluate(s=>PenConnection.show(s),b.snapshot());assert.equal(b.snapshot().motionReference.faulted,false);assert.equal(await page.locator('#calHome').isDisabled(),false);p.report({hms:[]});});
 await check('The Stop button is available while the first homing status request is still pending',async()=>{
  const original=p.fresh;let resume,entered;
  const started=new Promise(r=>{entered=r;}),gate=new Promise(r=>{resume=r;});
  p.fresh=async opts=>{if(opts?.fields?.includes('spd_mag')){entered();await gate;}return p.snapshot();};
  try{
   await page.locator('#calHome').click();await started;
   assert(await page.locator('#calStop').isVisible());assert(await page.locator('#calHome').isDisabled());
   const stop=page.waitForResponse(r=>r.url().endsWith('/api/stop'));
   await page.locator('#calStop').click();assert((await stop).ok());
  }finally{resume();p.fresh=original;}
  await page.waitForFunction(()=>document.getElementById('calStop').hidden);
  assert.equal(b.snapshot().busy,false);assert.equal(p.commands.length,0);
  await page.locator('#calBare').check();
 });
 await check('One UI click completes mock homing despite stale FAILED label; later telemetry retains the established position',async()=>{await page.locator('#calHome').click();await page.waitForFunction(()=>!document.querySelector('[data-cal-card="3"]').hidden);assert.equal(p.commands.filter(c=>/G28/.test(c.param||'')).length,1);assert.equal(b.snapshot().wizard.phase,'install');assert.deepEqual(b.snapshot().position,{x:100,y:90,z:60});p.report({nozzle_temper:29});assert.deepEqual(b.snapshot().position,{x:100,y:90,z:60});assert.equal(b.snapshot().motionReference.blockedReason,null);assert.equal(b.snapshot().fileTask,null);assert.deepEqual(errors,[]);});
 const update=async patch=>{p.report(patch);await page.evaluate(s=>PenConnection.show(s),b.snapshot());};
 await check('Installation shows a cooldown notice instead of inviting contact with a hot nozzle',async()=>{
  for(const patch of [{nozzle_temper:51},{nozzle_temper:49,bed_temper:46},{bed_temper:30,nozzle_target_temper:100},{nozzle_target_temper:0,bed_temper:null}]){
   await update(patch);
   assert.match(await page.locator('[data-cal-card="3"] h2').textContent(),/暂勿/);
   for(const id of ['calInstalled','calInstalledNext','calReuseHeight','calRaiseSpace'])assert(await page.locator('#'+id).isDisabled());
  }
  await update({nozzle_temper:50,bed_temper:45});
  assert(await page.locator('#calInstalled').isEnabled());assert.equal(p.commands.filter(c=>/G28/.test(c.param||'')).length,1);
 });
 await check('Speed changes during installation can be corrected without losing the calibration session',async()=>{
  const id=b.snapshot().wizard.id,count=p.commands.length;
  p.restoreNormalSpeed=async()=>p.report({spd_mag:100});
  await page.locator('#calInstalled').check();await update({spd_mag:166});
  assert(await page.locator('#calInstalledNext').isDisabled());assert(await page.locator('#calRestoreNormal').isEnabled());
  await page.locator('#calRestoreNormal').click();await page.waitForFunction(()=>!document.getElementById('calInstalled').disabled);
  assert.equal(await page.locator('#calInstalled').isChecked(),false);assert.equal(b.snapshot().wizard.id,id);
  assert.equal(p.commands.length,count);assert(await page.locator('#calRestoreNormal').isHidden());
 });
 await check('Extra clearance and a new Z move clear the previous installation and contact confirmations',async()=>{
  await page.locator('#calInstalled').check();assert(await page.locator('#calInstalledNext').isEnabled());
  await page.locator('#calRaiseSpace').click();await page.waitForFunction(()=>!document.getElementById('calInstalled').disabled);
  assert.equal(b.snapshot().position.z,70);assert.equal(await page.locator('#calInstalled').isChecked(),false);
  assert(await page.locator('#calInstalledNext').isDisabled());await page.locator('#calInstalled').check();
  await page.locator('#calInstalledNext').click();await page.locator('#calTouch').check();
  assert(await page.locator('#calRecord').isEnabled());await page.locator('#calDistance').fill('0.05');await page.locator('#calDown').click();
  await page.waitForFunction(()=>!document.getElementById('calTouch').disabled);assert.equal(b.snapshot().position.z,69.95);
  assert.equal(await page.locator('#calTouch').isChecked(),false);assert(await page.locator('#calRecord').isDisabled());
  assert.deepEqual(errors,[]);
 });
 await check('Stopped calibration without a position does not claim a park or leave stale coordinates',async()=>{
  const stopped={...b.snapshot(),position:null,positionIssue:{reason:'homing_lost'},wizard:null,run:{status:'stopped',note:'动作已停止，请核对当前位置。'}};
  await page.evaluate(s=>PenConnection.show(s),stopped);
  assert.doesNotMatch(await page.locator('#lanNotice').textContent(),/已抬笔返回/);
  for(const axis of ['X','Y','Z'])assert.equal(await page.locator('#lan'+axis).inputValue(),'');
 });
 fs.writeFileSync(path.resolve(__dirname,'../../cleared-task-results.json'),JSON.stringify({checks,physicalPrinterUsed:false},null,2));
 }finally{await browser?.close();await b?.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
