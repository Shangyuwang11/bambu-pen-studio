/* View-only desktop controls. Existing controllers own project and printer state. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const make = (tag, id, text) => {
    const node = document.createElement(tag);
    if (id) node.id = id;
    if (text) node.textContent = text;
    return node;
  };
  const icon = name => PenIcons.svg(name);
  const { tip, go } = PenNativeShell;
  const controls = make('div', 'viewControls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '画布视图');
  for (const [id, symbol, hint] of [
    ['panView', 'hand', '平移画布 · 也可按住空格拖动或用鼠标中键拖动'],
    ['zoomOut', 'minus', '缩小画布'],
    ['zoomReset', null, '复位视图'],
    ['zoomIn', 'plus', '放大画布']
  ]) {
    const button = make('button', id);
    button.setAttribute('aria-label', hint);
    tip(button, hint);
    if (symbol) button.append(icon(symbol));
    controls.append(button);
  }
  document.querySelector('.toolbar-end').before(controls);
  PenStudio.bindViewControls();
  // Keep the warning outside the artwork, even while zooming or panning.
  document.querySelector('.workspace-config').append($('reachabilityInfo'));
  const layerHelp = document.querySelector('.layers-section .section-help');
  if (layerHelp) tip(layerHelp, '拖动排序 · 双击或按回车编辑 · 右键查看更多 · Alt + ↑ ↓ 排序');
  const size = make('small', 'paperSizeReadout');
  $('paperFold').querySelector('summary').append(size);
  function showSize() {
    const {paper} = PenStudio.getSettings();
    const value = paper.w + ' × ' + paper.h + ' mm';
    if (size.textContent !== value) size.textContent = value;
  }
  showSize();
  window.addEventListener('penstudiochange', showSize);
  tip($('workspacePen'), () => $('workspacePen').selectedOptions[0]?.textContent);

  // Keep the select as the single source of truth for mode changes and validation.
  const select = $('taskMode');
  const switcher = make('div', 'sendModes');
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', '任务模式');
  switcher.setAttribute('aria-describedby', 'workspaceModeHelp');
  select.closest('label').hidden = true;
  select.closest('label').after(switcher);
  for (const [mode, symbol, label] of [['file', 'sdcard', '整图上传'], ['stream', 'wifi', '分段发送']]) {
    const button = make('button');
    button.dataset.mode = mode;
    button.append(icon(symbol), make('span', '', label));
    button.onclick = () => {
      if (select.disabled || select.value === mode) return;
      select.value = mode;
      select.dispatchEvent(new Event('change', {bubbles:true}));
    };
    switcher.append(button);
  }

  const send = $('lanQuickStart');
  const next = make('button', 'taskNext');
  const caption = make('span');
  next.append(caption, icon('arrow'));
  $('taskHeadline').after(next);
  const actions = {
    device: ['前往打印机', () => go('devices')],
    paper: ['查看画纸', () => PenWorkspaceUI.reveal('paperFold')],
    mount: ['笔架位置', () => PenWorkspaceUI.reveal('mountPositionFold')],
    speed: ['查看速度', () => PenWorkspaceUI.reveal('speedSettings')],
    profile: ['选择配置', () => PenWorkspaceUI.reveal('penLibraryFold')],
    calibrate: ['前往校准', () => go('calibration')]
  };
  function syncTask() {
    const working = send.dataset.working === 'true';
    for (const button of switcher.children) {
      button.setAttribute('aria-pressed', String(select.value === button.dataset.mode));
      button.disabled = select.disabled || working;
    }
    const step = send.dataset.nextStep;
    const recovery = $('motionRecoveryCard');
    const action = step === 'calibrate' && !recovery.hidden
      ? ['查看位置', () => recovery.scrollIntoView({block:'nearest'})]
      : actions[step === 'profile' && !PenProfilesUI.list().length ? 'calibrate' : step];
    next.hidden = !action || working;
    if (action) {
      if (next.dataset.label !== action[0]) caption.textContent = next.dataset.label = action[0];
      next.onclick = action[1];
    }
    $('taskPanel').dataset.working = String(working);
    // Keep actionable feedback visible even when the send button cannot receive focus.
    const hint = $('taskActionHint');
    hint.classList.toggle('show-reason', !working && !action && !!send.dataset.disabledReason && !$('taskDetail').textContent);
    $('taskProgress').hidden = !working && !$('taskProgress').value;
  }
  // The bridge may enter preflight or stop before a printer status event arrives.
  const observer = new MutationObserver(syncTask);
  observer.observe(send, {attributes:true, attributeFilter:['data-next-step','data-working','data-disabled-reason']});
  observer.observe(select, {attributes:true, attributeFilter:['disabled']});
  observer.observe($('taskProgress'), {attributes:true, attributeFilter:['value']});
  select.addEventListener('change', syncTask);
  window.addEventListener('penconnection', syncTask);
  syncTask();
})();
