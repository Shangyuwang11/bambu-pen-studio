'use strict';
const assert=require('node:assert/strict'),{createBridge}=require('../bridge/server.cjs'),{chromium}=require(process.env.A1_PEN_PLAYWRIGHT||'playwright');
(async()=>{const b=createBridge({printerFactory:()=>{throw Error('No real printer in UI audit');}});await b.listen(0);const browser=await chromium.launch({headless:true,...(process.env.A1_PEN_BROWSER?{executablePath:process.env.A1_PEN_BROWSER}:{})}),page=await browser.newPage(),errors=[];
 try{page.on('pageerror',e=>errors.push(e.message));await page.goto(b.origin);await page.waitForFunction(()=>document.documentElement.dataset.uiBoot==='ready');
  await page.evaluate(()=>PenProfilesUI.saveReference({...PenMachineUI.getProfile(),name:'Stable calibration',downZ:18,upZ:20,confirmed:true}));await page.locator('#penDialogConfirm').click();await page.waitForFunction(()=>!document.getElementById('penProfileDialog').open);
  const before=await page.evaluate(()=>({pen:PenStudio.getSettings().pen,profile:PenMachineUI.getProfile(),saved:PenProfilesUI.selected()}));
  await page.evaluate(()=>{window.PenDesktop={flush:async()=>{throw Error('TEST_DISK_FULL');}};});
  const failure=await page.evaluate(()=>PenProfilesUI.saveWidth(.9).then(()=>'',e=>e.message));assert.match(failure,/TEST_DISK_FULL/);
  assert.deepEqual(await page.evaluate(()=>PenProfilesUI.selected()),before.saved);assert.deepEqual(await page.evaluate(()=>PenStudio.getSettings().pen),before.pen,'failed width save must restore the live drawing settings');
  console.log('PASS failed width save rolls back live and saved settings');
  await page.evaluate(()=>{const input=document.getElementById('penWidth');input.value='.8';input.dispatchEvent(new Event('change',{bubbles:true}));});await page.waitForFunction(()=>document.getElementById('nibSaveStatus').textContent.includes('TEST_DISK_FULL'));assert.equal(await page.locator('#penWidth').inputValue(),String(before.pen.width));assert.deepEqual(await page.evaluate(()=>PenStudio.getSettings().pen),before.pen);
  await page.evaluate(()=>{document.getElementById('mountFrontCm').value='4.5';document.getElementById('mountFrontCm').dispatchEvent(new Event('input'));document.getElementById('mountApply').click();});await page.waitForFunction(()=>document.getElementById('mountStatus').textContent.includes('TEST_DISK_FULL'));assert.deepEqual(await page.evaluate(()=>PenMachineUI.getProfile()),before.profile);assert.deepEqual(await page.evaluate(()=>PenProfilesUI.selected()),before.saved);
  console.log('PASS failed typed-width and mount saves preserve active calibration and stored values');
  await page.evaluate(()=>{PenDesktop.flush=()=>new Promise(resolve=>window.finishSave=resolve);window.savingWidth=PenProfilesUI.saveWidth(.7);});await page.waitForFunction(()=>typeof finishSave==='function');assert.equal(await page.evaluate(()=>PenStudio.getSettings().pen.width),before.pen.width);
  assert.match(await page.evaluate(()=>PenProfilesUI.saveWidth(1).then(()=>'',e=>e.message)),/尚未完成/);assert.match(await page.evaluate(()=>PenProfilesUI.saveMount(PenMachineUI.getProfile()).then(()=>'',e=>e.message)),/尚未完成/);
  await page.evaluate(async()=>{finishSave();await savingWidth;delete window.PenDesktop;});assert.equal(await page.evaluate(()=>PenStudio.getSettings().pen.width),.7);assert.equal(await page.evaluate(()=>PenProfilesUI.selected().penSettings.width),.7);console.log('PASS delayed preset save rejects competing width/mount changes and commits one result');
  // A stop while image preparation is pending must cancel the future start,
  // including when the printer has nothing to stop yet.
  const snapshot=await page.evaluate(()=>({busy:false,localBusy:false,device:{model:'a1-mini',name:'A1 mini',serial:'TESTASYNC001'},printer:{connected:true,state:{gcode_state:'IDLE',home_flag:7,spd_mag:100,print_error:0,hms:[]}},position:{x:100,y:90,z:60},motionReference:{ready:true},run:{status:'calibrated'},wizard:{phase:'complete',profile:PenMachineUI.getProfile()}}));
  const posts=[];await page.route('**/api/**',async route=>{const url=new URL(route.request().url());if(route.request().method()==='POST')posts.push(url.pathname);await route.fulfill({json:snapshot});});
  await page.evaluate(s=>{PenConnection.show(s);window.realEnsure=PenStudio.ensureImagePaths;PenStudio.ensureImagePaths=()=>new Promise(resolve=>window.finishPaths=resolve);document.getElementById('lanObserved').checked=true;document.getElementById('lanObserved').dispatchEvent(new Event('change'));document.getElementById('lanQuickStart').click();},snapshot);await page.waitForFunction(()=>typeof finishPaths==='function');await page.evaluate(()=>document.getElementById('lanStop').click());await page.waitForTimeout(100);await page.evaluate(()=>{finishPaths();PenStudio.ensureImagePaths=realEnsure;});await page.waitForFunction(()=>document.getElementById('lanNotice').textContent.includes('取消'));assert.deepEqual(posts,['/api/stop']);console.log('PASS stop while preparing image paths never sends prepare/start after the delayed result');
  for(const change of [{device:{...snapshot.device,serial:'TESTASYNC002'}},{printer:{connected:false}},{position:null}]){
   const checked=await page.evaluate(({s,change})=>{
    PenConnection.show(s);const box=document.getElementById('lanObserved');box.checked=true;
    PenConnection.show({...s,...change});return box.checked;
   },{s:snapshot,change});
   assert.equal(checked,false,'an old confirmation must not apply to another printer or lost position');
  }
  console.log('PASS switching device, disconnect and loss of position clear the previous confirmation');
  let releasePrepare,enteredPrepare;
  const arrived=new Promise(resolve=>enteredPrepare=resolve),hold=new Promise(resolve=>releasePrepare=resolve);
  await page.route('**/api/prepare',async route=>{
   enteredPrepare();await hold;
   await route.fulfill({json:{...snapshot,prepared:{id:'stale',strokes:9182,bounds:{x:0,y:0,w:1,h:1}}}});
  });
  await page.evaluate(s=>{PenConnection.show(s);window.preparing=document.getElementById('lanPrepare').onclick();},snapshot);
  await arrived;await page.evaluate(()=>PenConnection.invalidate());releasePrepare();
  await page.evaluate(()=>window.preparing);
  assert(await page.locator('#lanUpload').isDisabled());
  assert.doesNotMatch(await page.locator('#lanJob').textContent(),/9182/);
  console.log('PASS editing the artwork while preparing discards the delayed upload result');
  await page.unroute('**/api/prepare');
  const switched={...snapshot,device:{...snapshot.device,serial:'TESTASYNC003'}};
  posts.length=0;
  await page.evaluate(async s=>{PenConnection.show(s);document.getElementById('lanObserved').checked=true;await document.getElementById('lanQuickStart').onclick();},switched);
  assert.deepEqual(posts,[],'do not prepare or start on the new target reported by the status request');
  assert.equal(await page.locator('#lanObserved').isChecked(),false);
  console.log('PASS quick send rechecks printer identity before submitting a design');
  const speedButtons=await page.evaluate(s=>{
   const available=()=>document.querySelectorAll('[data-live-speed]:enabled').length;
   const running={...s,busy:true,fileTask:{phase:'paused'},run:{status:'file_paused'}};
   PenConnection.show(running);const before=available();
   PenConnection.show({...running,run:{...running.run,stopRequested:true}});const after=available();
   PenConnection.show(s);return {before,after};
  },snapshot);
  assert(speedButtons.before>0);assert.equal(speedButtons.after,0);
  console.log('PASS a pending stop disables speed buttons even during a printer-reported pause');
  await page.unroute('**/api/**');
  for(const mode of ['stream','file']){
   const calls=[],suffix=mode==='file'?'-file':'',prepared={id:'ready',sha256:'test',strokes:1,bounds:{x:10,y:10,w:5,h:2},estimateSeconds:3,maxBatchSeconds:1};
   await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='POST')calls.push({path:url.pathname,body:req.postDataJSON()});
    await route.fulfill({json:{...snapshot,prepared,...(url.pathname==='/api/start-file'?{busy:true,fileTask:{phase:'starting'}}:{})}});
   });
   await page.evaluate(async({s,mode})=>{
    PenConnection.show(s);
    const selector=document.getElementById('taskMode');selector.value=mode;selector.dispatchEvent(new Event('change'));
    const box=document.getElementById('lanObserved');box.checked=true;box.dispatchEvent(new Event('change'));
    PenConnection.show(structuredClone(s));
    const send=document.getElementById('lanQuickStart');
    if(send.disabled)throw Error(send.title);
    await send.onclick();
   },{s:snapshot,mode});
   assert.deepEqual(calls.map(c=>c.path),['/api/prepare'+suffix,'/api/start'+suffix]);
   assert.equal(calls[1].body.id,prepared.id);assert.equal(calls[1].body.sha256,prepared.sha256);
   await page.unroute('**/api/**');
   console.log('PASS '+mode+' quick send survives an unchanged status refresh and starts the prepared design once');
  }
  let releaseStatus,enteredStatus;const statusArrived=new Promise(resolve=>enteredStatus=resolve),holdStatus=new Promise(resolve=>releaseStatus=resolve),newer=structuredClone(snapshot);newer.position.x=110;let held=false;
  await page.route('**/api/status**',async route=>{const force=new URL(route.request().url()).searchParams.get('fresh')==='1';if(force&&!held){held=true;enteredStatus();await holdStatus;await route.fulfill({json:snapshot});}else await route.fulfill({json:newer});});
  await page.evaluate(()=>{window.addEventListener('penconnection',e=>window.seenConnection=e.detail);window.pendingStatus=PenConnection.refreshStatus({force:true});});await statusArrived;await page.evaluate(s=>PenConnection.show(s),newer);releaseStatus();const observed=await page.evaluate(async()=>{await pendingStatus;return seenConnection;});assert.equal(observed.position.x,110,'late status must not overwrite newer IPC connection state');console.log('PASS stale status response cannot overwrite a newer connection/calibration snapshot');await page.unroute('**/api/status**');
  const priorLanguage=await page.evaluate(()=>localStorage.getItem('bambu-language'));await page.evaluate(()=>{window.PenDesktopAPI={setLanguage:async()=>{throw Error('TEST_LANGUAGE_SAVE');}};PenSettings.open('appearance');});await page.locator('#appLanguage').selectOption('en');await page.waitForFunction(()=>document.getElementById('settingsFeedback').textContent.includes('TEST_LANGUAGE_SAVE'));assert.equal(await page.evaluate(()=>PenI18n.language),'zh-CN');assert.equal(await page.locator('#appLanguage').inputValue(),'zh-CN');assert.equal(await page.locator('#appLanguage').isDisabled(),false);assert.equal(await page.evaluate(()=>localStorage.getItem('bambu-language')),priorLanguage);
  await page.evaluate(()=>{PenDesktopAPI.setLanguage=()=>new Promise(resolve=>window.finishLanguage=resolve);});await page.locator('#appLanguage').selectOption('en');await page.waitForFunction(()=>typeof finishLanguage==='function');assert.equal(await page.locator('#appLanguage').isDisabled(),true);assert.equal(await page.evaluate(()=>PenI18n.language),'zh-CN');await page.evaluate(()=>finishLanguage('en'));await page.waitForFunction(()=>PenI18n.language==='en');assert.equal(await page.locator('#appLanguage').isDisabled(),false);console.log('PASS failed language save preserves current language, delayed save locks the selector and commits once');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
