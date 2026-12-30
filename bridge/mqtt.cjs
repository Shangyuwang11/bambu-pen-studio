'use strict';
const tls=require('node:tls'),crypto=require('node:crypto'),{EventEmitter}=require('node:events'),Policy=require('./printer-policy.cjs');
const utf=s=>{const b=Buffer.from(s),n=Buffer.alloc(2);if(b.length>65535)throw Error('MQTT string too large');n.writeUInt16BE(b.length);return Buffer.concat([n,b]);};
function packet(h,b){let n=b.length,l=[];do{let d=n%128;n=Math.floor(n/128);if(n)d|=128;l.push(d);}while(n);return Buffer.concat([Buffer.from([h,...l]),b]);}
const KEYS=['gcode_state','gcode_file','subtask_name','home_flag','print_error','nozzle_temper','nozzle_target_temper','bed_temper','bed_target_temper','mc_percent','mc_remaining_time','mc_print_line_number','stg_cur','wifi_signal','sdcard','fun','spd_mag','spd_lvl'];
// Bambu Studio DeviceManager::parse_home_flag and DevStorage::SdcardState.
// Bits 8..9 describe the card, independently of the low XYZ bits. Some reports
// only contain the legacy presence boolean. A delta is not an all-clear.
function updateStorage(state,v){
 const hasCard=Object.hasOwn(v,'sdcard'),hasFlag=Policy.validHomeFlag(v.home_flag);
 if(!hasCard&&!hasFlag){
  if(v.msg===0){delete state.sdcard;delete state.sdcardState;}
  return false;
 }
 const bits=hasFlag?(v.home_flag>>>8)&3:null;
 let status;
 if(hasCard&&v.sdcard!==true)status=v.sdcard===false?'missing':'unknown';
 else if(bits===2||bits===3)status=bits===2?'abnormal':'readonly';
 else if(bits===1)status='ready';
 // A report containing just XYZ bits and the legacy boolean has no other
 // device flags. A packed status word with zero card bits means removal.
 else if(bits===0&&(!hasCard||(v.home_flag&~7)!==0))status='missing';
 else if(v.msg!==0&&Policy.storageWarning(state))status=state.sdcardState;
 else status='ready';
 state.sdcardState=status;
 state.sdcard=status!=='missing'&&status!=='unknown';
 return true;
}
function normalizeProgress(v){
 // Both wire types occur. Convert only fields actually present in this packet,
 // since motion receipts must never be synthesized from cached progress.
 for(const key of ['mc_percent','mc_remaining_time']){
  const value=v[key];
  if(typeof value==='string'&&/^\d{1,10}$/.test(value))v[key]=Number(value);
 }
}
class Printer extends EventEmitter {
 constructor(options){super();this.options=options;this.state={};this.lastStatus=0;this.statusRevision=0;this.fieldRevision={};this.fieldTime={};this.lastPacketAt=Date.now();this.full=false;this.pending=new Map();this.sequence=24000+crypto.randomInt(2000);this.input=Buffer.alloc(0);this.connected=false;this.version=null;}
 async connect(code){
  if(!/^[A-Za-z0-9]{8}$/.test(code))throw Error('Invalid access code');
  if(this.socket)throw Error('Already initialized');
  const ready=this.waitFor(()=>this.connected&&this.full,20000);
  ready.catch(()=>{});
  try{
  this.socket=tls.connect({...this.options,port:8883,rejectUnauthorized:true,checkServerIdentity:Policy.checkPrinterIdentity,minVersion:'TLSv1.2'},()=>{
   if(this.failure||this.socket.destroyed)return;
   const payload=Buffer.concat([utf('a1pen-'+crypto.randomBytes(8).toString('hex')),utf('bblp'),utf(code)]);
   try{this.socket.write(packet(0x10,Buffer.concat([utf('MQTT'),Buffer.from([4,0xC2,0,30]),payload])));}catch(e){this.fail(e);}finally{code='';}
  });
  this.socket.on('data',b=>{try{this.receive(b);}catch(e){this.fail(e);}});this.socket.on('error',e=>this.fail(e));this.socket.on('close',()=>this.fail(Error('Printer connection closed')));
  this.ping=setInterval(()=>this.heartbeat(),10000);
  }catch(e){this.fail(e);}
  try{await ready;return this.snapshot();}catch(e){this.close();throw e;}
 }
 fail(e){if(this.failure)return;e=Policy.connectionError(e);this.failure=e;this.connected=false;clearInterval(this.ping);for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(e);}this.pending.clear();if(this.socket&&!this.socket.destroyed)this.socket.destroy();this.emit('failure',e);}
 close(){this.fail(Error('Disconnected'));}
 heartbeat(now=Date.now()){
  if(!this.connected)return;
  if(now-this.lastPacketAt>45000){const e=Error('打印机连接已失去响应，正在等待重新连接');e.code='ETIMEDOUT';this.fail(e);return;}
  try{this.socket.write(Buffer.from([0xc0,0]));}catch(e){this.fail(e);}
 }
 snapshot(){const now=Date.now();return {connected:this.connected,tlsVerified:this.socket?.authorized===true,full:this.full,ageMs:now-this.lastStatus,fieldAgeMs:Object.fromEntries(Object.entries(this.fieldTime).map(([key,time])=>[key,now-time])),state:{...this.state},version:this.version};}
 async fresh({force=false,fields=[],background=false}={}){
  if(!this.connected)throw Error('Printer not connected');
  if(!Array.isArray(fields)||fields.some(k=>!KEYS.includes(k)&&k!=='hms'))throw Error('Invalid printer status fields');
  // A1 series 01.09.00.00 documents up to 10 seconds between unchanged
  // reports in Farm Manager. Allow jitter for idle dashboard polls only.
  // Strict checks still require fresh fields, with no change to motion timers.
  const aSeries=this.model==='a1'||this.model==='a1-mini';
  const idlePoll=background&&aSeries&&Policy.taskIdle(this.state);
  const age=Date.now()-this.lastStatus;
  if(!force&&!fields.length&&this.full&&age>=0&&age<(idlePoll?12000:5000))return this.snapshot();
  // UI polling, the wake handler and manual refresh can overlap. Share an
  // identical observation instead of flooding pushall and timing each one out.
  this.refreshes??=new Map();const key=[...new Set(fields)].sort().join(',');
  if(this.refreshes.has(key))return this.refreshes.get(key);
  const before=this.statusRevision;
  const pending=Promise.resolve().then(async()=>{
   const observed=this.waitFor(()=>this.full&&this.statusRevision>before&&fields.every(k=>this.fieldRevision[k]>before),aSeries?12500:8000);observed.catch(()=>{});
   try{this.publish('pushing','pushall',{version:1,push_target:1});return await observed;}
   catch(e){
    // Missing optional fields is not a broken TCP session. The caller still
    // fails its strict observation, while a responding printer stays connected.
    if(this.statusRevision<=before)this.fail(e);throw e;
   }
  }).finally(()=>{if(this.refreshes.get(key)===pending)this.refreshes.delete(key);});
  this.refreshes.set(key,pending);return pending;
 }
 idle({homed=false,operation='motion',thermal='cold'}={}){const s=this.snapshot();if(!s.connected||!s.full||s.ageMs>10000)throw Error('Printer status is missing or stale');const acknowledgedCancellation=s.state.gcode_state==='FAILED'&&s.state.print_error===0&&Array.isArray(s.state.hms)&&Policy.blockingHms(s.state).length===0&&this.cancelledTaskIsIdle?.()===true;if(!Policy.taskIdle(s.state)&&!acknowledgedCancellation)throw Error('Printer is busy');Policy.assertOperation(s.state,operation);if(s.state.nozzle_target_temper!==0||s.state.bed_target_temper!==0)throw Error('打印机仍设定了加热目标，请先关闭喷嘴和热床加热');if(!['cold','bare','observed'].includes(thermal))throw Error('未知温度检查模式');if(!Number.isFinite(s.state.nozzle_temper)||!Number.isFinite(s.state.bed_temper))throw Error('尚未收到有效的喷嘴与热床温度');if(thermal==='cold'&&(s.state.nozzle_temper>50||s.state.bed_temper>45))throw Error('加热已关闭；喷嘴 '+Math.round(s.state.nozzle_temper)+'°C、热床 '+Math.round(s.state.bed_temper)+'°C。装夹与绘画前请等喷嘴降至 50°C、热床降至 45°C 以下；已有校准参数保留');if(homed&&!Policy.axesHomed(s.state.home_flag)&&this.retainedPositionConfirmed?.()!==true)throw Error('XYZ homing is not confirmed');return s;}
 waitFor(predicate,ms){if(this.failure)return Promise.reject(this.failure);return new Promise((resolve,reject)=>{let timer;const clean=()=>{clearTimeout(timer);this.off('update',check);this.off('failure',bad);};const check=()=>{if(predicate()){clean();resolve(this.snapshot());}};const bad=e=>{clean();reject(e);};timer=setTimeout(()=>bad(Error('Printer observation timed out')),ms);this.on('update',check);this.on('failure',bad);check();});}
 publish(section,command,fields={},ack=false,ackTimeoutMs=12000){
  if(!this.connected)throw Error('Printer not connected');
  const allowed={info:['get_version'],pushing:['pushall'],print:['gcode_line','gcode_file','project_file','print_speed','stop','clean_print_error'],system:['uiop']};if(!allowed[section]?.includes(command))throw Error('Command not supported');
  if(command==='clean_print_error'&&(fields.print_error!==Policy.STORAGE_FAULT||fields.subtask_id!==''))throw Error('Only the verified storage error can be acknowledged');
  if(command==='uiop'&&(fields.name!=='print_error'||fields.action!=='close'||fields.source!==1||fields.type!=='dialog'||fields.err!=='0500C010'))throw Error('Only the verified storage dialog can be acknowledged');
  if(!Number.isFinite(ackTimeoutMs)||ackTimeoutMs<1||ackTimeoutMs>2147483647)throw Error('Invalid acknowledgement timeout');
  const sequence_id=String(++this.sequence),body={[section]:{...fields,command,sequence_id}};
  let result=Promise.resolve({sequence_id,sent:true});if(ack)result=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(sequence_id);reject(Error('Command acknowledgement timed out; delivery is uncertain, do not retry automatically'));},ackTimeoutMs);this.pending.set(sequence_id,{command,resolve,reject,timer});});
  try{this.socket.write(packet(0x30,Buffer.concat([utf('device/'+this.options.servername+'/request'),Buffer.from(JSON.stringify(body))])));}catch(e){const pending=this.pending.get(sequence_id);if(pending){this.pending.delete(sequence_id);clearTimeout(pending.timer);pending.reject(e);result.catch(()=>{});return result;}throw e;}return result;
 }
 // M400/M73 acknowledges execution, not the three axis bits. A shared
 // dashboard refresh can predate G28. Require an axis report from the exact
 // completion packet or later, including packets received before the ACK.
 async confirmHoming({cancelled=()=>false,completionRevision,timeoutMs=this.model==='a1'||this.model==='a1-mini'?12500:8000}={}){
  const earliest=Number.isSafeInteger(completionRevision)&&completionRevision>0?completionRevision:this.statusRevision+1;
  return new Promise((resolve,reject)=>{
   let done=false,timer,poll;
   const finish=(error,confirmed=false)=>{
    if(done)return;
    done=true;clearTimeout(timer);clearInterval(poll);
    this.off('update',check);this.off('failure',finish);
    if(error)reject(error);else resolve(confirmed);
   };
   const check=()=>{
    if(done)return;
    if(cancelled())return finish();
    try{
     this.idle({thermal:'bare'});
     if(this.state.spd_mag!==100)throw Error('速度倍率改变，请重新核对位置');
     const flag=this.state.home_flag;
     if(this.fieldRevision.home_flag>=earliest&&Policy.axesHomed(flag))finish(null,true);
    }catch(e){finish(e);}
   };
   const request=()=>{
    if(done)return;
    if(cancelled())return finish();
    try{Promise.resolve(this.publish('pushing','pushall',{version:1,push_target:1})).catch(finish);}
    catch(e){finish(e);}
   };
   this.on('update',check);this.on('failure',finish);
   timer=setTimeout(()=>finish(cancelled()?null:Error('未收到本次 XYZ 归零确认，未移动到安装位置。请查看打印机状态，暂勿装回纸笔。')),timeoutMs);
   poll=setInterval(request,1000);
   check();request();
  });
 }
 async probe(){this.idle();const motion=require('./motion.cjs');return await motion.ensureReady(this,false)||motion.run(this,'',0,{homed:false});}
 async restoreNormalSpeed(){
  await this.fresh({force:true,fields:['gcode_state','print_error','hms','spd_mag','nozzle_temper','nozzle_target_temper','bed_temper','bed_target_temper']});this.idle();
  if(this.state.spd_mag===100)return this.snapshot();
  let cleanup;const observed=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{cleanup();reject(Error('尚未收到正常倍率的实时确认，请刷新机器状态'));},8000);
   const status=value=>{if(value.print?.command==='push_status'&&Object.hasOwn(value.print,'spd_mag')&&value.print.spd_mag===100){cleanup();resolve(this.snapshot());}};
   const failure=e=>{cleanup();reject(e);};cleanup=()=>{clearTimeout(timer);this.off('message',status);this.off('failure',failure);};this.on('message',status);this.on('failure',failure);
  });observed.catch(()=>{});
  try{await Promise.all([this.publish('print','print_speed',{param:'2'},true),observed]);this.idle();if(this.state.spd_mag!==100)throw Error('打印机倍率已再次变化，请重新检查');return this.snapshot();}finally{cleanup();}
 }
 async acknowledgeStorageError(){
  this.idle({operation:'motion'});if(!Policy.storageFault(this.state)||this.state.sdcard!==true||Policy.storageWarning(this.state))throw Error('当前不是可确认的存储卡错误');
  // Bambu Studio DeviceManager.cpp uses these two commands. Their delivery is
  // not proof of recovery: only a new raw push_status with print_error=0 is.
  let cleanup;const observed=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{cleanup();reject(Error('打印机尚未确认存储错误已解除，请在机器上检查存储卡'));},8000);
   const status=value=>{if(value.print?.command==='push_status'&&Object.hasOwn(value.print,'print_error')&&value.print.print_error===0){cleanup();resolve(this.snapshot());}};
   const failure=e=>{cleanup();reject(e);};cleanup=()=>{clearTimeout(timer);this.off('message',status);this.off('failure',failure);};this.on('message',status);this.on('failure',failure);
  });observed.catch(()=>{});
  try{this.publish('print','clean_print_error',{subtask_id:'',print_error:Policy.STORAGE_FAULT});this.publish('system','uiop',{name:'print_error',action:'close',source:1,type:'dialog',err:'0500C010'});this.publish('pushing','pushall',{version:1,push_target:1});return await observed;}finally{cleanup();}
 }
 receive(b){this.input=Buffer.concat([this.input,b]);if(this.input.length>2*1024*1024)throw Error('MQTT frame budget exceeded');while(this.input.length>=2){let n=0,m=1,p=1,done=false;for(let i=0;i<4;i++){if(p>=this.input.length)return;const d=this.input[p++];n+=(d&127)*m;if(!(d&128)){done=true;break;}m*=128;}if(!done||n>1024*1024)throw Error('Invalid MQTT length');if(this.input.length<p+n)return;const h=this.input[0],body=this.input.subarray(p,p+n);this.input=this.input.subarray(p+n);this.handle(h,body);}}
 handle(h,b){
  if(this.failure)return;
  this.lastPacketAt=Date.now();
  const type=h>>4;
  if(type===13){if(b.length)throw Error('Invalid MQTT ping response');return;}
  if(type===2){if(b.length!==2||b[1]!==0)throw Error('Printer login rejected');this.socket.write(packet(0x82,Buffer.concat([Buffer.from([0,1]),utf('device/'+this.options.servername+'/report'),Buffer.from([0])])));return;}
  if(type===9){if(b.length<3||b.readUInt16BE(0)!==1||b[2]===128)throw Error('Subscription rejected');this.connected=true;this.publish('pushing','pushall',{version:1,push_target:1});return;}
  if(type!==3)return;
  if(b.length<2)throw Error('Malformed MQTT message');const n=b.readUInt16BE(0);let p=n+2;if(p>b.length)throw Error('Invalid topic');const topic=b.subarray(2,p).toString();if(((h>>1)&3)===1){if(p+2>b.length)throw Error('Missing packet id');this.socket.write(packet(0x40,b.subarray(p,p+2)));p+=2;}else if((h>>1)&3)throw Error('Unexpected MQTT QoS');
  if(topic!=='device/'+this.options.servername+'/report')return;const j=JSON.parse(b.subarray(p).toString());
  if(j.info?.command==='get_version')this.version=(Array.isArray(j.info.module)?j.info.module:[]).filter(m=>m&&typeof m==='object').map(m=>({name:m.name,sw_ver:m.sw_ver,hw_ver:m.hw_ver,project_name:m.project_name}));
  if(j.print?.command==='push_status'){
   const v=j.print,now=Date.now(),revision=++this.statusRevision;
   const mark=k=>{this.fieldRevision[k]=revision;this.fieldTime[k]=now;};
   normalizeProgress(v);
   // Even an identical file can be run twice between calibration requests.
   if(Object.hasOwn(v,'gcode_state')&&v.gcode_state!==this.state.gcode_state)this.taskRevision=(this.taskRevision||0)+1;
   for(const k of KEYS)if(k!=='sdcard'&&Object.hasOwn(v,k)){this.state[k]=v[k];mark(k);}
   if(updateStorage(this.state,v))mark('sdcard');
   else if(v.msg===0){delete this.fieldRevision.sdcard;delete this.fieldTime.sdcard;}
   if(Object.hasOwn(v,'hms')){
    // Malformed diagnostics block motion but must not tear down the MQTT link.
    const hms=Array.isArray(v.hms)?v.hms:[null];
    this.state.hms=hms.map(x=>({attr:x?.attr,code:x?.code}));mark('hms');
   }
   if(v.msg===0)this.full=true;
   this.lastStatus=now;
  }
  for(const section of ['print','info']){const v=j[section],pending=this.pending.get(String(v?.sequence_id));if(pending&&v.command===pending.command){this.pending.delete(String(v.sequence_id));clearTimeout(pending.timer);if(String(v.result).toLowerCase()==='success')pending.resolve(v);else pending.reject(Error('Printer command rejected: '+String(v.reason||v.result||'no success result')));}}
  this.emit('message',j);this.emit('update',this.snapshot());
 }
}
module.exports={Printer,packet,utf};
