(function(){
 'use strict';const $=id=>document.getElementById(id),key='a1-pen-library-v1';
 let status=null,working=false,startingHome=false,savedId='',saving=false,library=[],poll=null,readVersion=0,failedSaveStamp='',pageActive=false,returnPage='design',coordinateOnly=false,coordinateSessionId=null;
 const stamp=w=>w?`${w.id}:${w.revision||0}`:'';
 try{const v=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(v))library=v.map(PenMachine.validateProfile);}catch{}
 const active=()=>status?.wizard;
 function list(){const s=$('penLibrary');s.replaceChildren(new Option('选择已保存的配置…',''));library.forEach((p,i)=>s.add(new Option(p.name+' · 落笔 '+p.downZ+' mm',String(i))));}
 function note(t){$('calNote').textContent=t;}
 function stage(){const w=active(),p=w?.phase;if(coordinateOnly&&(!coordinateSessionId||w?.id!==coordinateSessionId))return 1;return ['homing','parking'].includes(p)?2:p==='install'||p==='jogging'&&w.resumePhase==='install'?3:['adjust','jogging','approaching'].includes(p)?4:['returning','complete'].includes(p)?5:1;}
 function distanceFrom(id,max){const raw=$(id).value.trim(),v=Number(raw);if(!raw||!Number.isFinite(v)||v<0.05||v>max||Math.abs(v*20-Math.round(v*20))>1e-7)throw Error(`请输入 0.05–${max} mm 的正数距离，以 0.05 mm 为增量。`);return v;}
 function target(){let v;try{v=distanceFrom('calDistance',50);}catch{}const z=status?.position?.z;$('calTarget').textContent=Number.isFinite(z)&&Number.isFinite(v)?`目标：下降 Z ${PenCore.round(z-v)} · 抬高 Z ${PenCore.round(z+v)} mm`:'输入距离，再选择下降或抬高。';}
 function render(){const w=active(),n=stage(),busy=working||status?.busy===true,connected=status?.printer?.connected===true,storageFault=status?.motionReference?.storageFault===true,faulted=typeof status?.motionReference?.faulted==='boolean'?status.motionReference.faulted:!storageFault&&Number(status?.printer?.state?.print_error)>0||!!status?.printer?.state?.hms?.length,machineBusy=status?.motionReference?.blockedReason==='printer_busy';
  document.querySelectorAll('[data-cal-card]').forEach(e=>e.hidden=Number(e.dataset.calCard)!==n);
  document.querySelectorAll('[data-cal-step]').forEach(e=>{e.hidden=coordinateOnly&&e.dataset.calStep==='4';e.classList.toggle('current',Number(e.dataset.calStep)===n);e.classList.toggle('done',Number(e.dataset.calStep)<n);e.setAttribute('aria-current',Number(e.dataset.calStep)===n?'step':'false');});
  $('calTitle').textContent=coordinateOnly?'恢复机器坐标':'校准';$('calPageIntro').textContent=coordinateOnly?'校准配置保留。只重新建立机器坐标，沿用已测笔高，不再触碰测量。':'只在需要重新测量笔高时使用。已保存的配置在“校准配置”中直接选择。';document.querySelector('.cal-sidebar-note').textContent=coordinateOnly?'暂时取下纸笔后归零，再装回相同纸笔，沿用保存的高度。':'换笔、换纸厚度或重新装夹后，请重新校准。';$('calInstalled').parentElement.lastChild.textContent=coordinateOnly?'已装回同一支笔，伸出长度、纸厚未变，笔尖悬空':'纸笔已装好、笔尖悬空，没有手推机器';$('calInstalledNext').textContent=coordinateOnly?'沿用校准配置并完成':'开始调高度';$('calGoDesign').textContent=coordinateOnly?'继续发送':'设置作品';$('calQuickOffset').hidden=coordinateOnly;document.querySelector('.cal-refine-details').hidden=coordinateOnly;$('calSavePen').hidden=coordinateOnly;
  $('calConnection').textContent=connected?(status?.device?.name||'打印机')+' 已连接':'打印机未连接';$('calConnection').dataset.connected=String(connected);$('calConnect').hidden=connected;$('calConnect').disabled=busy;
  $('calCurrentStep').textContent=`步骤 ${coordinateOnly&&n===5?4:n} / ${coordinateOnly?4:5}`;$('calPageStatus').textContent=busy?'机器正在移动':faulted?'先解除故障':machineBusy?'打印机正在执行任务':w?.phase==='complete'&&n===5?'已就绪':n>1?'正在调整':connected?'可以开始':'先连接打印机';$('calPageStatus').dataset.busy=String(busy);$('calPageStatus').dataset.complete=String(w?.phase==='complete'&&n===5);
  const heat=status?.printer?.state;
  const heatTarget=heat&&(heat.nozzle_target_temper!==0||heat.bed_target_temper!==0);
  const unknownTemperature=!Number.isFinite(heat?.nozzle_temper)||!Number.isFinite(heat?.bed_temper);
  const hot=heat?.nozzle_temper>50||heat?.bed_temper>45;
  const thermalMessage=heatTarget?'请先关闭喷嘴和热床加热':unknownTemperature?'等待打印机回报温度':hot?'请等待喷嘴降至 50°C、热床降至 45°C 或以下，再装回纸笔':'';
  const speedMismatch=connected&&heat?.spd_mag!==100;
  $('calRestoreNormal').hidden=!speedMismatch||![1,3,4,5].includes(n);
  $('calRestoreNormal').disabled=busy||machineBusy||faulted||!!thermalMessage||!Number.isFinite(heat?.spd_mag);
  if(startingHome||w?.confirmingHoming)$('calPageStatus').textContent=startingHome?'正在检查打印机状态':'正在确认归零';
  else if(!busy&&connected&&!machineBusy&&!faulted){
   if(n===3&&thermalMessage)$('calPageStatus').textContent='暂勿装回纸笔';
   else if(speedMismatch)$('calPageStatus').textContent='请先恢复正常倍率';
  }
  const blocked=!connected||faulted||machineBusy||speedMismatch||!!thermalMessage;
  const installBlocked=busy||blocked||w?.phase!=='install';
  const adjustBlocked=busy||blocked||w?.phase!=='adjust';
  const homeBlocked=busy?'机器正在执行动作，请等待结束':!connected?'请先连接打印机':status?.device?.model&&status.device.model!==PenStudio.getSettings().machine.model?'画布机型与打印机不一致，请先在打印机页切换画布':faulted?'打印机有阻塞运动的故障，请查看机身屏幕':machineBusy?'打印机正在执行其他任务，请先结束任务':heatTarget||unknownTemperature?thermalMessage:speedMismatch?'请保持打印机速度倍率100%':!$('calBare').checked?'请确认纸笔已取下、原打印板已放好':'';$('calHome').disabled=!!homeBlocked;$('calHome').title=homeBlocked||'归零并抬高到安装位置';$('calHome').setAttribute('aria-describedby','calMotion');const chosen=window.PenProfilesUI?.selected(),reference=chosen?{name:chosen.name,downZ:chosen.profile.downZ}:status?.calibrationReference;$('calReuse').hidden=coordinateOnly||!reference||w?.phase!=='install';$('calReuseSummary').textContent=reference?`使用 ${reference.name} · 落笔 Z${reference.downZ} mm`:'';$('calReuseHeight').disabled=installBlocked||!$('calReuseUnchanged').checked||!$('calInstalled').checked;
  if(blocked){
   for(const id of ['calInstalled','calReuseUnchanged','calTouch','calUnchanged'])$(id).checked=false;
   $('calReuseHeight').disabled=true;
  }
  $('calInstalled').disabled=$('calReuseUnchanged').disabled=$('calRaiseSpace').disabled=installBlocked;
  $('calInstalledNext').disabled=installBlocked||!$('calInstalled').checked;
  const installCard=document.querySelector('[data-cal-card="3"]');
  installCard.querySelector('h2').textContent=thermalMessage?'暂勿装回纸笔':'装回纸和笔';
  installCard.querySelector('p').textContent=thermalMessage||'贴平纸张，装好笔，让笔尖保持悬空。纸张位置在画布中设置。';
  document.querySelectorAll('[data-z-step]').forEach(b=>b.disabled=adjustBlocked);for(const id of ['calDown','calUp','calTouch'])$(id).disabled=adjustBlocked;
  $('calRecord').disabled=adjustBlocked||!$('calTouch').checked;
  const canStop=startingHome||status?.busy&&['homing','parking','jogging','approaching','returning'].includes(w?.phase);
  $('calStop').hidden=!canStop;$('calStop').disabled=!canStop;
  $('closeCalibration').disabled=busy||saving;$('calAgain').disabled=busy||saving;$('calGoDesign').disabled=w?.phase!=='complete'||saving||savedId!==stamp(w);
  let sameHeight=false;try{const p=PenMachineUI.getProfile();sameHeight=p.confirmed&&p.downZ===w?.contact?.downZ&&p.upZ===w?.contact?.upZ&&PenMachine.machineMatch(p.machine,PenStudio.getSettings().machine);}catch{}
  const quickBlocked=busy||saving||!connected||!status?.position||w?.phase!=='complete'||savedId!==stamp(w)||!sameHeight;
  document.querySelectorAll('[data-height-offset]').forEach(b=>b.disabled=quickBlocked);for(const id of ['calOffsetDown','calOffsetUp'])$(id).disabled=quickBlocked;$('calOffsetUndo').disabled=quickBlocked||!w?.heightEdit?.previous;
  $('calOffsetSummary').textContent=w?.contact?`落笔 Z${w.contact.downZ} mm · 抬笔 Z${w.contact.upZ} mm · 间隙 ${PenCore.round(w.contact.upZ-w.contact.downZ)} mm`:'';
  $('calRefine').disabled=busy||blocked||saving||w?.phase!=='complete'||!status?.position||!$('calUnchanged').checked; $('calRecord').textContent=w?.mode==='refine'?'应用微调并抬笔返回':'确认高度并返回安装位置'; $('calPenName').disabled=busy;$('calLoadPen').disabled=busy||!['complete','cancelled','error',undefined].includes(w?.phase);
  const p=status?.position,contact=w?.contact||w?.previousContact;$('calHeightValue').textContent=p?`${PenCore.round(p.z)} mm`:'—';$('calPenValue').textContent=PenMachineUI.getProfile().confirmed?(PenMachineUI.getProfile().name||'未保存的校准参考'):'暂无配置';$('calPaperHeight').textContent=p&&contact?'距记录纸面 '+PenCore.round(p.z-contact.downZ)+' mm':contact?'已保存落笔高度 '+contact.downZ+' mm · 机器位置待建立':'尚未记录笔高';$('calPosition').textContent=p?`X ${PenCore.round(p.x)} · Y ${PenCore.round(p.y)} · Z ${PenCore.round(p.z)} mm`:'归零后自动建立坐标';
  $('calMotion').textContent=faulted?'打印机有阻塞运动的故障，请查看机身屏幕；已保存的校准配置保留。':storageFault?'存储卡读写异常（0500-C010）：整图上传暂不可用，可以继续归零和高度调整。'+(n===1?($('calBare').checked?'点击“归零并抬高”继续。':'先确认纸笔已取下。'):(w?.message||'')):homeBlocked&&n===1?homeBlocked+'。':coordinateOnly&&n===1?'取下纸笔后，点击归零建立机器坐标；沿用保存的笔高。':w?.message||status?.positionIssue?.message||'按顺序完成下面的步骤。';$('calProgress').max=Math.max(1,w?.total||1);$('calProgress').value=w?.progress||0;$('calProgress').hidden=!status?.busy&&!w?.progress;
  $('calCompleteTitle').textContent=w?.phase==='complete'?(coordinateOnly?'机器坐标已恢复':w.profile?.xyReference==='local-test'?'高度校准完成 · XY尚未对位':'校准配置已就绪'):'正在抬笔返回';
  $('calCompleteText').textContent=w?.phase==='complete'&&w?.contact?`落笔 ${w.contact.downZ} mm · 抬笔 ${w.contact.upZ} mm。`+(status?.position?'本次机器坐标可用，可以继续发送任务。':'笔高已保留；机器坐标单独在发送页恢复，不需要重新测笔高。'):'正在抬高笔尖并返回安装位置，请稍候。';
  if(startingHome)$('calMotion').textContent='正在检查打印机状态，请勿装回纸笔';
  else if((n===3||n===4)&&!faulted&&connected){
   if(machineBusy)$('calMotion').textContent='打印机正在执行其他任务，请先结束任务';
   else if(thermalMessage)$('calMotion').textContent=thermalMessage+(unknownTemperature?'':' · '+Math.round(heat.nozzle_temper)+'°C / '+Math.round(heat.bed_temper)+'°C');
   else if(speedMismatch)$('calMotion').textContent='请保持打印机速度倍率100%';
  }
  $('calFailure').hidden=!['error','cancelled'].includes(w?.phase);if(!$('calFailure').hidden)$('calFailure').textContent=w.message;target();
 }
 async function applyComplete(force=false){const w=active();if(w?.phase!=='complete'||savedId===stamp(w)||saving||!force&&failedSaveStamp===stamp(w))return;saving=true;render();try{
  PenMachineUI.setProfile(w.profile,true);PenConnection.setPosition(status.position);if(window.PenDesktop)await PenDesktop.flush();savedId=stamp(w);failedSaveStamp='';note('校准配置已生效。保存后可整套选择；任务完成、取消和重新排版不会清掉已测笔高。');

 }catch(e){failedSaveStamp=stamp(w);note((w.heightEdit?'高度已修正，但保存到电脑失败：':'机器已完成返回，但参数保存失败：')+e.message+'。点击“重试保存”，不会重复微调或移动。');}finally{saving=false;$('calRetrySave').hidden=savedId===stamp(w);render();}}
 function accept(v){if(status?.wizard?.id===v.wizard?.id&&(v.wizard?.revision||0)<(status?.wizard?.revision||0))return;const changed=['x','y','z'].some(k=>status?.position?.[k]!==v.position?.[k])||stamp(status?.wizard)!==stamp(v.wizard);if(changed||!v.printer?.connected){
   for(const id of ['calTouch','calInstalled','calReuseUnchanged','calUnchanged'])$(id).checked=false;
  }
  status=v;render();if(changed&&v.position&&!v.busy)PenConnection.setPosition(v.position);applyComplete();}
 async function attempt(fn){if(working||saving)return;working=true;readVersion++;render();try{const v=await fn();if(v){PenConnection.show(v);accept(v);}}catch(e){note(e.message);try{accept(await PenConnection.api('status'));}catch{status=null;render();}}finally{working=false;render();}}
 async function refresh(){const version=++readVersion;try{const v=await PenConnection.refreshStatus();if(version===readVersion&&!working)accept(v);}catch(e){if(version===readVersion&&!working)note(e.message);}}
 function canOpen(){if(PenPrinterModels.supported(PenStudio.getSettings().machine.model))return true;window.dispatchEvent(new CustomEvent('penconnectionerror',{detail:'当前机型尚未适配连接与校准，请使用 A1 mini、A1、P1S，或先进行排版与 SVG 导出。'}));return false;}
 function enter(){if(pageActive)return;pageActive=true;if($('machineDialog').open)$('machineDialog').close();if(!$('calibrationDialog').open)$('calibrationDialog').show();if(!$('calPenName').value)$('calPenName').value=PenMachineUI.getProfile().name||'校准配置';list();render();refresh();clearInterval(poll);poll=setInterval(refresh,1000);requestAnimationFrame(()=>{if(pageActive)$('calTitle').focus({preventScroll:true});});}
 function leave(){pageActive=false;clearInterval(poll);poll=null;readVersion++;if($('calibrationDialog').open)$('calibrationDialog').close();}
 function open(options={}){if(!canOpen())return false;coordinateOnly=options.coordinateOnly===true;coordinateSessionId=null;const previous=document.body.dataset.page;if(previous!=='calibration')returnPage=previous||'design';if(window.PenNativeShell)PenNativeShell.go('calibration');else if(window.PenSimpleUI)PenSimpleUI.page('calibration');else{document.body.dataset.page='calibration';enter();}render();return true;}
 function close(destination=returnPage){if(working||status?.busy||saving)return false;if(window.PenNativeShell)PenNativeShell.go(destination);else if(window.PenSimpleUI)PenSimpleUI.page(destination);else leave();return true;}
 $('openCalibration').onclick=open;$('closeCalibration').onclick=()=>close();
 window.addEventListener('penpagechange',e=>{const page=e.detail||document.body.dataset.page;if(page==='calibration')enter();else{if(page)returnPage=page;leave();}});
 $('calibrationDialog').addEventListener('cancel',e=>{e.preventDefault();$('closeCalibration').click();});for(const id of ['calBare','calInstalled','calTouch','calUnchanged','calReuseUnchanged'])$(id).onchange=render;$('calDistance').oninput=target;
 $('calConnect').onclick=()=>{if(window.PenDesktopAPI?.reconnect)return attempt(()=>PenDesktopAPI.reconnect());window.PenNativeShell?.go('devices');};
 $('calHome').onclick=()=>attempt(async()=>{startingHome=true;render();let r;
  try{r=await PenConnection.api('wizard/home',{bare:$('calBare').checked});}finally{startingHome=false;}
  if(coordinateOnly)coordinateSessionId=r.wizard?.id;PenMachineUI.markChanged();savedId='';for(const id of ['calBare','calInstalled','calTouch','calUnchanged','calReuseUnchanged'])$(id).checked=false;$('calPenName').value=PenMachineUI.getProfile().name||'校准配置';note('归零和定位期间请让手离开机器，等提示后再装回纸笔。');return r;});
 $('calRefine').onclick=()=>attempt(async()=>{const p=PenMachineUI.getProfile(),r=await PenConnection.api('wizard/refine',{id:active().id,unchanged:$('calUnchanged').checked,profile:p});$('calLift').value=PenCore.round(p.upZ-p.downZ);$('calDistance').value='0.05';$('calTouch').checked=false; $('calUnchanged').checked=false;PenMachineUI.markChanged();savedId='';note('先回到原校准点和接触高度，再直接上下微调。纸张位置与图案坐标不变；轻触后重新勾选确认。');return r;});
 function offsetHeight(delta,undo=false){return attempt(()=>PenConnection.api('wizard/offset-height',{id:active()?.id,revision:active()?.revision||0,profile:PenMachineUI.getProfile(),...(undo?{undo:true}:{delta})}));}
 document.querySelectorAll('[data-height-offset]').forEach(b=>b.onclick=()=>offsetHeight(Number(b.dataset.heightOffset)));
 function customOffset(direction){try{return offsetHeight(direction*distanceFrom('calOffsetDistance',3));}catch(e){note(e.message);}}
 $('calOffsetDown').onclick=()=>customOffset(-1);$('calOffsetUp').onclick=()=>customOffset(1);$('calOffsetUndo').onclick=()=>offsetHeight(0,true);
 $('calReuseHeight').onclick=()=>attempt(()=>PenConnection.api('wizard/reuse-height',{id:active()?.id,installed:$('calInstalled').checked,unchanged:$('calReuseUnchanged').checked,preset:window.PenProfilesUI?.selected()||undefined,profile:PenMachineUI.getProfile()}));
 $('calInstalledNext').onclick=()=>attempt(()=>PenConnection.api(coordinateOnly?'wizard/reuse-height':'wizard/installed',{id:active().id,installed:$('calInstalled').checked,...(coordinateOnly?{unchanged:true,preset:window.PenProfilesUI?.selected()||undefined,profile:PenMachineUI.getProfile()}: {})}));
 function jog(delta,continuous=false){$('calInstalled').checked=$('calReuseUnchanged').checked=$('calTouch').checked=false;return attempt(()=>PenConnection.api('wizard/jog',{id:active().id,delta,continuous}));}
 function customJog(direction){try{return jog(direction*distanceFrom('calDistance',50),$('calContinuous').checked);}catch(e){note(e.message);}}
 $('calRaiseSpace').onclick=()=>jog(10,true);document.querySelectorAll('[data-z-step]').forEach(b=>b.onclick=()=>jog(Number(b.dataset.zStep)));$('calDown').onclick=()=>customJog(-1);$('calUp').onclick=()=>customJog(1);
 $('calRestoreNormal').onclick=()=>attempt(()=>PenConnection.api('speed/normal',{}));
 $('calStop').onclick=async()=>{try{await PenConnection.api('stop',{});note('已请求停止后续移动，当前已发送的动作会先到达终点，连续移动不能中途撤销。');}catch(e){note(e.message);}};
 $('calRecord').onclick=()=>attempt(async()=>{const name=$('calPenName').value.trim();if(!name)throw Error('请为校准配置填写名称');if(library.length>=100&&!library.some(p=>p.name===name))throw Error('笔资料已满，请使用已有名称更新参数');return PenConnection.api('wizard/finish',{id:active().id,lift:Number($('calLift').value),contact:$('calTouch').checked,profile:{...PenMachineUI.getProfile(),name}});});
 function restart(){return attempt(async()=>{const r=await PenConnection.api('wizard/new',{recalibrate:true});coordinateOnly=false;coordinateSessionId=null;PenMachineUI.markChanged();for(const id of ['calBare','calInstalled','calTouch','calUnchanged','calReuseUnchanged'])$(id).checked=false;$('calPenName').value=PenMachineUI.getProfile().name||'校准配置';savedId='';note('重新测量当前配置；原来保存的数值会保留，完成后点击保存更新。');return r;});}
 $('calAgain').onclick=restart;
 $('calGoDesign').onclick=()=>close(coordinateOnly?'task':'design');$('calRetrySave').onclick=()=>applyComplete(true);
 $('calLoadPen').onclick=()=>{note('已保存的配置请在“校准配置”选择，整套参数会直接应用。');window.PenNativeShell?.go('setup');};
 window.addEventListener('penconnection',e=>{if(!working)accept(e.detail);});window.PenCalibration={open,recalibrate:()=>{if(open())return restart();},openCoordinates:()=>open({coordinateOnly:true}),enter,leave,canOpen,isOpen:()=>pageActive};list();render();
})();
