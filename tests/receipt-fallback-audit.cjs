'use strict';
const assert=require('assert/strict'),{EventEmitter}=require('events'),fs=require('fs'),path=require('path'),motion=require('../bridge/motion.cjs');
const checks=[];async function test(name,fn){await fn();checks.push({name,pass:true});console.log('PASS '+name);}
class Fake extends EventEmitter{
 constructor(state='FAILED'){super();this.state={gcode_state:state,mc_percent:0,mc_remaining_time:0,spd_mag:100};this.sent=[];this.pinned=true;this.silent=false;this.rejected=false;}
 async fresh(){}idle(){if(['RUNNING','PAUSE'].includes(this.state.gcode_state))throw Error('Busy');}
 async publish(section,command,fields){if(section==='pushing')return {};this.sent.push(fields.param);if(this.rejected)throw Error('Rejected');const m=/M73 P(\d+) R(\d+)/.exec(fields.param);if(m&&!this.silent)setTimeout(()=>{if(!this.pinned)this.state.mc_percent=+m[1];this.state.mc_remaining_time=+m[2];this.emit('message',{print:{command:'push_status',mc_percent:this.state.mc_percent,mc_remaining_time:this.state.mc_remaining_time}});},1);return{result:'success'};}
}
(async()=>{
 await test('A1 FINISH at 100% discards an IDLE probe and verifies remaining time before homing, once per task',async()=>{
  const p=new Fake('IDLE');p.model='a1';p.pinned=false;
  await motion.ensureReady(p,false,'cold',30);
  p.pinned=true;Object.assign(p.state,{gcode_state:'FINISH',mc_percent:100});
  const ready=await motion.ensureReady(p,false,'bare',30);
  assert.equal(ready?.receiptField,'mc_remaining_time');
  assert.equal(p.sent.length,2);assert(p.sent.every(s=>!/^G/m.test(s)));
  await motion.run(p,'G28\n',0,{homed:false,thermal:'bare',timeoutMs:30});
  assert.equal(p.sent.filter(s=>/G28/.test(s)).length,1);
  await motion.ensureReady(p,true,'cold',30);
  assert.equal(p.sent.length,3);
 });
 await test('A1 FINISH with fixed remaining time can still use percent after an acknowledged empty probe',async()=>{
  const p=new Fake('FINISH');p.model='a1';p.state.mc_percent=100;
  p.publish=async function(section,command,{param}){
   if(section==='pushing')return {};
   this.sent.push(param);
   this.state.mc_percent=Number(/M73 P(\d+)/.exec(param)[1]);
   this.emit('message',{print:{command:'push_status',mc_percent:this.state.mc_percent}});
   return {result:'success'};
  };
  const ready=await motion.ensureReady(p,false,'bare',18);
  assert.equal(ready.receiptField,'mc_percent');
  assert.equal(p.sent.length,2);assert(p.sent.every(s=>!/^G/m.test(s)));
 });
 await test('Probe timeout without ACK sends no second packet or motion and distinguishes a failed preflight',async()=>{
  const p=new Fake('FINISH');p.publish=async function(section,cmd,{param}){this.sent.push(param);return new Promise(()=>{});};
  await assert.rejects(motion.ensureReady(p,false,'bare',18),e=>e.code==='MOTION_RECEIPT_TIMEOUT'&&/未发送移动/.test(e.message));
  assert.equal(p.sent.length,1);assert(!/^G/m.test(p.sent[0]));
 });
 await test('Percent and remaining time can arrive as separate deltas, but intervening progress cancels the marker',async()=>{
  for(const conflict of [false,true]){
   const p=new Fake('IDLE');p.state.mc_remaining_time=12;
   p.publish=async function(section,cmd,{param}){
    const delta=patch=>{Object.assign(this.state,patch);this.emit('message',{print:{command:'push_status',...patch}});};
    delta({mc_percent:Number(/M73 P(\d+)/.exec(param)[1])});
    if(conflict)delta({mc_percent:0});
    delta({mc_remaining_time:0});return{result:'success'};
   };
   const r=motion.run(p,'G1 Z60 F300\n',1,{timeoutMs:20});
   if(conflict)await assert.rejects(r,e=>e.code==='MOTION_RECEIPT_TIMEOUT');
   else assert.equal((await r).completedPackets,1);
  }
 });
 await test('FAILED with pinned percent negotiates only an empty R probe, then confirms ordered movement packets with distinct increasing markers',async()=>{const p=new Fake();const ready=await motion.ensureReady(p,false,'cold',20);assert.equal(ready.receiptField,'mc_remaining_time');assert.equal(p.state.mc_percent,0);assert.match(p.sent[0],/^M400\nM73 P0 R\d+\n$/);const first=p.state.mc_remaining_time;const r=await motion.run(p,'G90\nG1 X101 F300\n',1,{timeoutMs:30});assert.equal(r.completedPackets,1);assert.ok(r.marker>first);const high=r.marker;p.state.mc_remaining_time=0;const after=await motion.run(p,'',0,{timeoutMs:30});assert.ok(after.marker>high,'Countdown and reset cannot reuse a previously accepted marker');});
 await test('Other terminal states with pinned percent can switch after a failed empty probe without ever resending motion',async()=>{const p=new Fake('FINISH');const r=await motion.ensureReady(p,false,'cold',10);assert.equal(r.receiptField,'mc_remaining_time');assert.equal(p.sent.length,2);assert.ok(p.sent.every(s=>!/^G/m.test(s)));});
 await test('A connection already verified through P renegotiates if a later failed task pins percent',async()=>{const p=new Fake('IDLE');p.pinned=false;assert.equal((await motion.ensureReady(p,false,'cold',20)).receiptField,'mc_percent');p.state.gcode_state='FAILED';p.pinned=true;assert.equal((await motion.ensureReady(p,false,'cold',20)).receiptField,'mc_remaining_time');});
 await test('Cached values, ACK-only and stale fields do not confirm execution; timeout never repeats a motion packet',async()=>{const p=new Fake();await motion.ensureReady(p,false,'cold',20);p.silent=true;const n=p.sent.length;await assert.rejects(motion.run(p,'G90\nG1 Z60 F300\n',1,{timeoutMs:15}),e=>e.code==='MOTION_RECEIPT_TIMEOUT');assert.equal(p.sent.length,n+1);assert.equal(p.listenerCount('message'),0);assert.equal(p.listenerCount('failure'),0);});
 await test('A rejected probe never switches or retries and cannot unlock homing',async()=>{const p=new Fake('IDLE');p.rejected=true;await assert.rejects(motion.ensureReady(p,false,'cold',15),/Rejected/);assert.equal(p.sent.length,1);});
 await test('A missing fresh R field cannot pass by copying the expected marker into a cached snapshot',async()=>{const p=new Fake();p.publish=async function(section,command,v){if(section==='pushing')return{};this.sent.push(v.param);this.state.mc_remaining_time=+(/R(\d+)/.exec(v.param)[1]);this.emit('message',{print:{command:'push_status',mc_percent:0}});return{result:'success'};};await assert.rejects(motion.ensureReady(p,false,'cold',15),e=>e.code==='MOTION_RECEIPT_TIMEOUT');assert.equal(p.sent.length,1);});
 await test('Manual connection test uses the same verified fallback on first and subsequent requests',async()=>{const p=new Fake(),{Printer}=require('../bridge/mqtt.cjs');const first=await Printer.prototype.probe.call(p),second=await Printer.prototype.probe.call(p);assert.equal(first.receiptField,'mc_remaining_time');assert.equal(second.receiptField,'mc_remaining_time');assert.ok(second.marker>first.marker);assert.ok(p.sent.every(s=>/^M400\nM73 P0 R\d+\n$/.test(s)));});
 fs.writeFileSync(path.resolve(__dirname,'../../receipt-fallback-results.json'),JSON.stringify({checks,physicalMotionSent:false},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
