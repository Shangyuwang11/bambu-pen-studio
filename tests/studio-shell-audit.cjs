'use strict';
const assert = require('node:assert/strict');
const {createBridge} = require('../bridge/server.cjs');
const {chromium} = require(process.env.A1_PEN_PLAYWRIGHT || 'playwright');

(async () => {
  const bridge = createBridge({printerFactory: () => { throw Error('No printer access during UI tests'); }});
  await bridge.listen(0);
  const browser = await chromium.launch({headless:true, executablePath:process.env.A1_PEN_BROWSER || undefined});
  const page = await browser.newPage({viewport:{width:1366,height:800}});
  const errors = [], requests = [];
  page.setDefaultTimeout(5000);
  const ids = () => page.evaluate(() => PenStudio.getState().objects.map(o => o.id));
  const click = selector => page.locator(selector).click();
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  try {
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.method() === 'POST') requests.push(request.url()); });
    await page.goto(bridge.origin);
    await page.waitForFunction(() => document.documentElement.dataset.uiBoot === 'ready');
    await page.evaluate(() => PenNativeShell.go('design'));
    await frame();
    await click('#openProfileLibrary');
    assert(await page.locator('#penLibraryFold').evaluate(n => n.open));
    await click('#editDrawingStyle');
    await frame();
    assert(await page.locator('#speedSettings').evaluate(n => n.open));
    assert(await page.locator('#speedSettings > summary').evaluate(n =>
      n.getBoundingClientRect().top >= document.getElementById('workspaceSettings').getBoundingClientRect().top-1));
    assert(await page.locator('#speedPresetRow').evaluate(n =>
      n.getBoundingClientRect().bottom <= document.getElementById('workspaceSettings').getBoundingClientRect().bottom));
    await click('#speedSettings > summary');
    const first = page.locator('#layers .layer').first();
    const last = page.locator('#layers .layer').last();
    const original = await ids();
    assert(original.length > 1);
    await first.dblclick();
    assert(await page.locator('#closeObjectEditor').isVisible());
    await click('#closeObjectEditor');
    await first.dragTo(last, {targetPosition:{x:20,y:32}});
    assert.deepEqual(await ids(), [...original.slice(1), original[0]]);
    assert(await page.locator('#layerDown').isDisabled());
    await last.press('Alt+ArrowUp');
    assert.equal((await ids()).at(-2),original[0]);
    await click('#undo');
    await click('#undo');
    assert.deepEqual(await ids(),original);
    await first.click();
    const canvas = page.locator('#canvas');
    const rect = await canvas.boundingBox();
    const point = await page.evaluate(() => {
      const {objects:[o],paper} = PenStudio.getState();
      return PenStudio.project([paper.x+o.x+3,paper.y+o.y+3]);
    });
    await canvas.click({position:{x:point[0],y:point[1]}});
    assert.equal(await page.evaluate(() => PenStudio.getSelected()),original[0]);
    assert(await page.locator('#redo').isEnabled());
    await click('#redo');
    assert.equal((await ids()).at(-1), original[0]);
    await click('#undo');
    await canvas.dblclick({position:{x:point[0],y:point[1]}});
    assert(await page.locator('#closeObjectEditor').isVisible());
    await click('#closeObjectEditor');
    console.log('PASS layer drag, keyboard order, double-click edit and click selection preserve redo');

    const state = await page.evaluate(() => PenStudio.getState());
    const project = () => page.evaluate(() => PenStudio.project([45,60]));
    const [px,py] = await project();
    await page.mouse.move(rect.x+px,rect.y+py);
    await page.mouse.wheel(0,-120);
    await page.waitForFunction(() => document.getElementById('zoomReset').textContent === '110%');
    const [x,y] = await project();
    assert(Math.hypot(x-px,y-py)<1);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(rect.x+px+31,rect.y+py+20,{steps:4});
    await page.mouse.up({button:'middle'});
    await frame();
    const [pannedX,pannedY] = await project();
    assert(Math.hypot(pannedX-x-31,pannedY-y-20)<1);
    await click('#zoomReset');
    assert.deepEqual(await project(),[px,py]);
    await click('#panView');
    await page.mouse.move(rect.x+px,rect.y+py);
    await page.mouse.down();
    await page.mouse.move(rect.x+px+24,rect.y+py+31,{steps:3});
    await page.mouse.up();
    await frame();
    assert.notDeepEqual(await project(),[px,py]);
    await click('#fit');
    assert.deepEqual(await project(),[px,py]);
    await canvas.click({position:{x:10,y:10}});
    await page.keyboard.down('Space');
    await page.mouse.move(rect.x+px,rect.y+py);
    await page.mouse.down();
    await page.mouse.move(rect.x+px+26,rect.y+py+27,{steps:3});
    await page.mouse.up();
    await page.keyboard.up('Space');
    await frame();
    assert.notDeepEqual(await project(),[px,py]);
    await click('#fit');
    assert.deepEqual(await page.evaluate(() => PenStudio.getState()),state);
    assert(await page.locator('#redo').isEnabled());
    await click('#sceneView');
    assert(await page.locator('#viewControls').isHidden());
    await click('#topView');
    console.log('PASS cursor-anchored zoom, middle/hand pan, reset and view switching leave artwork intact');

    await page.locator('#lanObserved').check();
    await click('[data-mode=stream]');
    assert.equal(await page.locator('#taskMode').inputValue(),'stream');
    assert(!await page.locator('#lanObserved').isChecked());
    assert.equal(await page.locator('[data-mode=stream]').getAttribute('aria-pressed'),'true');
    await click('#taskNext');
    assert.equal(await page.evaluate(() => document.body.dataset.page),'devices');
    await page.keyboard.press('Delete');
    assert.deepEqual(await ids(),original);
    for(const model of ['a1-mini','a1','p1s']){
      await click('#printerChoices [data-model="'+model+'"]');
      assert.equal(await page.locator('#deviceModel').inputValue(),model);
      assert.equal(await page.evaluate(() => document.activeElement.id),'lanIP');
      await click('#deviceCancel');
    }
    await click('#deviceAdd');
    assert.equal(await page.locator('#deviceModel').inputValue(),'');
    await click('#deviceCancel');
    await click('#stepDesign');
    const snapshot = bridge.snapshot();
    await page.evaluate(s => {
      PenConnection.show({...s,busy:true,fileTask:{phase:'running',percent:12}});
    }, snapshot);
    assert(await page.locator('#lanStop').isVisible());
    assert(await page.locator('#liveDown').isHidden());
    assert(await page.locator('[data-mode=stream]').isDisabled());
    await page.evaluate(s => PenConnection.show({...s,busy:false,fileTask:{phase:'complete',percent:100}}),snapshot);
    await click('[data-mode=stream]');
    assert.match(await page.locator('#workspaceModeHelp').textContent(),/在线/);
    assert.doesNotMatch(await page.locator('#taskHeadline').textContent(),/绘画完成/);
    assert(await page.locator('#taskProgress').isHidden());
    await page.evaluate(s => PenConnection.show(s), snapshot);
    console.log('PASS manual printer cards, guarded shortcuts, busy cancel, mode switch and stale file status');

    for(const theme of ['light','dark']){
      await page.evaluate(value => PenAppearance.setTheme(value),theme);
      for (const language of ['zh-CN','en']) {
        await page.evaluate(value => PenI18n.setLanguage(value),language);
        for (const width of [900,1024,1100,1366]) {
          await page.setViewportSize({width,height:width===900?640:720});
          await frame();
          const problems = await page.evaluate(() => {
            const inside = (node,parent) => {
              const b=node.getBoundingClientRect(), p=parent.getBoundingClientRect();
              return b.width>0 && b.height>0 && b.left>=p.left-1 && b.right<=p.right+1 && b.top>=p.top-1 && b.bottom<=p.bottom+1;
            };
            const profile=document.getElementById('openProfileLibrary');
            if(profile.scrollWidth>profile.clientWidth+1) return ['profile button overflow'];
            const checks = [['#openProfileLibrary','.workspace'],['#zoomReset','.workspace'],['#fit','.workspace'],['#reachabilityInfo','.workspace'],['#canvas','.workspace'],['#duplicate','.left-panel'],['#remove','.left-panel'],['#lanQuickStart','#taskPanel'],['#taskNext','#taskPanel'],['#sendModes','#taskPanel']];
            return checks.filter(([n,p]) => !inside(document.querySelector(n),document.querySelector(p)));
          });
          assert.deepEqual(problems,[],theme+' '+language+' '+width+' '+JSON.stringify(problems));
          assert.equal(await page.locator('[data-mode=stream]').textContent(),language==='en'?'Stream':'分段发送');
        }
      }
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests,[]);
    console.log('PASS bilingual light/dark layouts at four desktop widths, no printer writes');
  } finally {
    await browser.close();
    await bridge.close();
  }
})().catch(error => {console.error(error);process.exitCode=1;});
