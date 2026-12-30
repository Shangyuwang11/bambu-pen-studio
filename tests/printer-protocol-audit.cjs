'use strict';
const assert=require('node:assert/strict'),tls=require('node:tls'),{EventEmitter}=require('node:events');
const {Printer,utf}=require('../bridge/mqtt.cjs'),{Ftps}=require('../bridge/ftps.cjs');
const Policy=require('../bridge/printer-policy.cjs'),Feedback=require('../feedback-policy.js');
const {recheckStorage}=require('../bridge/storage-recovery.cjs'),{createBridge}=require('../bridge/server.cjs');
const {createAutoConnect}=require('../desktop/autoconnect.cjs');
const serial='TESTPRINTER0O1A',other='TESTPRINTER001A',accessCode='TESTCODE';
const options={servername:serial,host:'192.168.240.10'};
const idle={gcode_state:'IDLE',spd_mag:100,print_error:0,hms:[],nozzle_temper:25,bed_temper:25,nozzle_target_temper:0,bed_target_temper:0};
function report(p,fields){
 p.handle(0x30,Buffer.concat([utf('device/'+serial+'/report'),Buffer.from(JSON.stringify({print:{command:'push_status',msg:1,...fields}}))]));
}
async function check(name,fn){await fn();console.log('PASS '+name);}
(async()=>{
 await check('A1 repeated FINISH after a file task gets a new empty probe, including numeric string reports',async()=>{
  const motion=require('../bridge/motion.cjs'),p=new Printer(options),sent=[];
  p.connected=true;p.model='a1';
  report(p,{...idle,msg:0,home_flag:7,gcode_state:'FINISH',mc_percent:'100',mc_remaining_time:'0'});
  p.publish=async(section,command,{param})=>{
   assert.equal(command,'gcode_line');assert.match(param,/^M400\nM73 P100 R\d+\n$/);
   sent.push(param);report(p,{mc_remaining_time:/R(\d+)/.exec(param)[1]});return {result:'success'};
  };
  try{
   await motion.ensureReady(p);await motion.ensureReady(p);assert.equal(sent.length,1);
   report(p,{gcode_state:'RUNNING'});await assert.rejects(motion.ensureReady(p),/busy/i);
   report(p,{gcode_state:'FINISH',mc_remaining_time:'0'});
   await motion.ensureReady(p);
   assert.equal(sent.length,2);assert.notEqual(sent[0],sent[1]);
  }finally{p.close();}
 });
 await check('Numeric A1 identity uses the exact 15 characters, including leading zeroes and SAN precedence',()=>{
  const id='039000000000009',cn={CN:id},verify=Policy.checkPrinterIdentity;
  assert.equal(verify(id,{subject:cn}),undefined);
  for(const cert of [
   {},{subject:{CN:id.slice(1)}},{subject:{CN:id.slice(0,-1)+'8'}},{subject:{CN:id+'.'}},
   {subject:{CN:[other,id]}},{subject:{CN:'*'}},{subject:{CN:id+'\0other'}},
   {subject:cn,subjectaltname:'DNS:'+other},{subject:cn,subjectaltname:'URI:'+id},
   {subject:cn,subjectaltname:'DNS:'+id+'0'},{subject:cn,subjectaltname:'DNS:*'},
   {subject:cn,subjectaltname:'DNS:'+id,raw:Buffer.from('unreadable')}
  ]){
   const error=verify(id,cert);
   assert.equal(error?.code,'ERR_TLS_CERT_ALTNAME_INVALID');
   assert(!error.stack.includes(id)&&!error.cert&&!error.host);
  }
  assert.equal(verify(serial,{subject:{CN:serial}}),undefined);
  assert.equal(verify(serial,{subject:{CN:serial},subjectaltname:'DNS:'+other}).code,'ERR_TLS_CERT_ALTNAME_INVALID');
 });
 await check('A1 certificate mismatch is rejected before authentication and redacted across MQTT, FTPS and feedback',async()=>{
  const original=tls.connect,writes=[],ports=[],pair={...options,serial,ip:options.host,accessCode,model:'a1'};
  const mismatch=()=>tls.checkServerIdentity(serial,{subject:{CN:other}});
  const safe=e=>{assert.equal(e.code,'ERR_TLS_CERT_ALTNAME_INVALID');assert.match(e.message,/证书.*序列号/);assert(!e.cert&&!e.host);assert(![serial,other,accessCode].some(s=>e.stack.includes(s)));return true;};
  const raw=String(mismatch());assert(raw.includes(serial)&&raw.includes(other));
  for(const message of [raw,"Hostname/IP does not match certificate's altnames: Host: "+serial+". is not in the cert's altnames: DNS:"+other]){
   const c=Feedback.classify(message);assert.equal(c.action,'devices');assert(!c.reportable);
   const r=Feedback.normalize({message,steps:message,diagnostics:true,stack:message});
   assert(![serial,other].some(s=>JSON.stringify(r).includes(s)));
  }
  let saved=false;
  tls.connect=opts=>{
   assert.equal(opts.rejectUnauthorized,true);assert.equal(opts.servername,serial);ports.push(opts.port);
   assert.equal(opts.checkServerIdentity,Policy.checkPrinterIdentity);
   const s=Object.assign(new EventEmitter(),{destroy(){this.destroyed=true;},setTimeout(){},write(x){writes.push(x);}});
   queueMicrotask(()=>s.emit('error',mismatch()));return s;
  };
  const b=createBridge({caPath:__filename,onCredentials:()=>{saved=true;}});
  try{
   await assert.rejects(b.connect(pair),safe);
   const auto=createAutoConnect({bridge:b,loadPair:()=>pair});await auto.connect();
   const message=auto.status().error;
   assert(!message.includes(serial)&&!message.includes(other));assert.equal(Feedback.classify(message).id,'printer_identity');
   assert.equal(saved,false);assert.equal(b.snapshot().device,null);
   await assert.rejects(new Ftps(options).connect(),safe);
   const f=new Ftps(options);f.socket={getSession(){}};
   f.command=async cmd=>cmd==='EPSV'?{code:229,text:'(|||3001|)'}:{code:150};
   await assert.rejects(f.transfer('RETR /mock'),safe);
   assert.deepEqual(ports,[8883,8883,990,3001]);assert.deepEqual(writes,[]);
  }finally{tls.connect=original;await b.close();}
 });
 for(const model of ['a1','a1-mini']){
  await check(model+' tolerates 10 s idle reports but refreshes on demand, for actions and while running',async()=>{
   const p=new Printer(options);p.model=model;p.connected=true;
   report(p,{...idle,msg:0,home_flag:263});let requests=0,waitMs=0;
   const wait=p.waitFor.bind(p);p.waitFor=(predicate,ms)=>{waitMs=ms;return wait(predicate,ms);};
   p.publish=(section,command)=>{assert.equal(section,'pushing');assert.equal(command,'pushall');requests++;report(p,{...idle,home_flag:263});};
   p.lastStatus=Date.now()-10000;await p.fresh({background:true});assert.equal(requests,0);
   await p.fresh({force:true});assert.equal(requests,1);assert(waitMs>10000);
   p.lastStatus=Date.now()-7000;await p.fresh();assert.equal(requests,2);
   report(p,{gcode_state:'RUNNING'});p.lastStatus=Date.now()-7000;await p.fresh({background:true});assert.equal(requests,3);
   p.lastStatus=Date.now()-13000;await p.fresh({background:true});assert.equal(requests,4);
   p.lastStatus=Date.now()+30000;await p.fresh({background:true});assert.equal(requests,5);p.close();
  });
  await check(model+' card states, split updates, write protection, fresh status and malformed diagnostics',async()=>{
   const p=new Printer(options);p.model=model;p.connected=true;
   report(p,{...idle,msg:0,home_flag:263});
   assert.equal(p.state.sdcard,true);p.idle({homed:true,operation:'file'});
   for(const [bits,status] of [[3,'readonly'],[2,'abnormal']]){
    report(p,{home_flag:(bits<<8)|7,sdcard:true});report(p,{sdcard:true});report(p,{wifi_signal:'-30dBm'});
    assert.equal(p.state.sdcardState,status);assert.equal(Policy.fileBlockedReason(p.state),'sdcard_'+status);
    p.idle({homed:true});assert.throws(()=>p.idle({operation:'file'}),/只读|异常/);
    p.publish=()=>report(p,{...idle,home_flag:(bits<<8)|7});
    await assert.rejects(recheckStorage({printer:p,ftpFactory:()=>assert.fail('A blocked card must not be probed')}),/只读|异常/);
   }
   report(p,{home_flag:7});assert.equal(Policy.fileBlockedReason(p.state),'missing_sdcard');
   report(p,{home_flag:263,sdcard:false});assert.equal(p.state.sdcard,false);
   report(p,{home_flag:578635159&~768,sdcard:true});assert.equal(p.state.sdcard,false);
   report(p,{home_flag:7,sdcard:true,msg:0});assert.equal(p.state.sdcard,true);
   report(p,{...idle,msg:0,sdcard:true});assert.equal(Policy.fileBlockedReason(p.state),null);
   report(p,{...idle,msg:0});assert.equal(p.state.sdcard,undefined);assert.equal(p.fieldRevision.sdcard,undefined);
   p.publish=()=>report(p,{...idle,hms:[{code:4<<16}],home_flag:578635159});
   const storage=await recheckStorage({printer:p,ftpFactory:()=>({async connect(){},async login(){},async probeStorage(){return{writable:true};},close(){}})});
   assert(storage.writable);assert.equal(p.fieldRevision.sdcard,p.statusRevision);
   for(const hms of [[null],{},null]){
    report(p,{hms});assert(p.connected);assert.throws(()=>p.idle(),/fault/);
   }
   p.close();
  });
  await check(model+' numeric string receipts are decoded only on the actual packet',()=>{
   const p=new Printer(options);p.model=model;let latest;
   p.on('message',j=>{latest=j.print;});
   report(p,{msg:0,mc_percent:'42',mc_remaining_time:'0'});assert.equal(latest.mc_percent,42);assert.equal(p.state.mc_remaining_time,0);
   report(p,{mc_remaining_time:'215'});assert.equal(latest.mc_remaining_time,215);assert(!Object.hasOwn(latest,'mc_percent'));assert.equal(p.state.mc_percent,42);
   for(const value of ['1.0','100%','',false,null,'-1','1e2']){report(p,{mc_percent:value});assert(!Number.isInteger(latest.mc_percent));}
  });
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
