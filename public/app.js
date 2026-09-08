const state = {
  authenticated: false,
  status: null,
  config: null,
  snapshots: [],
  tasks: [],
  resources: null,
  modLab: null,
  resourceSignature: '',
  logId: 0,
  selectedFile: null,
  worldFile: null,
  modFiles: [],
  polling: null
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && typeof options.body !== 'string' && !(options.body instanceof Blob)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers });
  if (response.status === 401) {
    showLogin();
    throw new Error('请重新登录');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `请求失败 (${response.status})`);
  return payload;
}

function showLogin() {
  state.authenticated = false;
  $('#app').classList.add('hidden');
  $('#login-screen').classList.remove('hidden');
}

function showApp() {
  state.authenticated = true;
  $('#login-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  refreshAll();
  if (!state.polling) state.polling = setInterval(refreshAll, 2500);
}

function toast(message, error = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = `toast${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.add('hidden'), 4500);
}

function humanSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes) || 0;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function duration(seconds) {
  if (!seconds) return '—';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours}时 ${minutes}分`;
  return `${minutes}分`;
}

const stateNames = { running: '运行中', starting: '启动中', stopping: '停止中', stopped: '已停止', crashed: '异常退出' };
const taskNames = {
  snapshot: '创建快照',
  restore: '恢复快照',
  import: '迁移服务器',
  'world-import': '导入世界',
  'world-switch': '切换世界',
  'mods-import': '安装模组',
  'mods-update': '更新模组',
  'mod-lab-install': '挂载挂机挖矿',
  'mod-lab-toggle': '切换实验模组',
  'mod-lab-test': '验证实验模组'
};

function renderStatus() {
  if (!state.status) return;
  const server = state.status;
  const running = server.state === 'running';
  const transitional = ['starting', 'stopping'].includes(server.state);
  $('#metric-state').textContent = stateNames[server.state] || server.state;
  $('#metric-pid').textContent = server.pid ? `PID ${server.pid}` : server.exit ? `退出码 ${server.exit.code ?? '—'}` : 'Java 进程未运行';
  $('#metric-uptime').textContent = duration(server.uptimeSeconds);
  $('#metric-snapshots').textContent = String(state.snapshots.length);
  $('#sidebar-state').textContent = stateNames[server.state] || server.state;
  $('#sidebar-dot').classList.toggle('running', running);
  const pill = $('#status-pill');
  pill.className = `status-pill ${server.state}`;
  pill.querySelector('span').textContent = stateNames[server.state] || server.state;
  $('#start-server').disabled = running || transitional;
  $('#stop-server').disabled = !running || transitional;
  $('#restart-server').disabled = !running || transitional;
  $('#quick-toggle').textContent = running ? '安全停止' : '启动服务器';
  $('#quick-toggle').disabled = transitional;
  $('#command-input').disabled = !running;
  $('#console-status').textContent = running ? 'CONNECTED' : 'DISCONNECTED';
}

function renderResources() {
  if (!state.resources) return;
  $('#current-world').textContent = state.resources.world.available
    ? state.resources.world.name
    : `${state.resources.world.name}（未找到）`;
  $('#current-mods').textContent = `${state.resources.mods.enabledCount} / ${state.resources.mods.count} 已启用`;

  const gameplay = state.resources.gameplay;
  const signature = JSON.stringify({
    worlds: state.resources.worlds.map((world) => [world.name, world.active]),
    mods: state.resources.mods.entries.map((mod) => [mod.name, mod.enabled, mod.size]),
    gameplay
  });
  if (signature === state.resourceSignature) return;
  state.resourceSignature = signature;

  if (gameplay) {
    $('#world-difficulty').value = gameplay.difficulty;
    $('#xbox-auth-required').checked = gameplay.bedrock.xboxAuthenticationRequired;
    $('#bedrock-auth-state').textContent = gameplay.bedrock.xboxAuthenticationRequired
      ? 'Xbox 正版验证：已开启'
      : 'Xbox 正版验证：已关闭（不推荐）';
    const names = gameplay.bedrock.recentGamertags;
    $('#bedrock-identity-note').textContent = names.length
      ? `最近识别到 ${names.length} 个独立 GamerTag：${names.join('、')}`
      : '尚未在当前日志中识别到手机玩家。';
    const relay = $('#skin-relay-state');
    relay.textContent = gameplay.bedrock.skinRelay === 'degraded' ? '皮肤同步异常' : gameplay.bedrock.skinRelay === 'healthy' ? '皮肤同步正常' : '等待玩家登录';
    relay.classList.toggle('error', gameplay.bedrock.skinRelay === 'degraded');
  }

  const worldList = $('#world-list');
  if (!state.resources.worlds.length) {
    worldList.className = 'selection-list empty-state';
    worldList.textContent = '没有找到世界目录';
  } else {
    worldList.className = 'selection-list';
    worldList.innerHTML = state.resources.worlds.map((world) => `
      <div class="selection-row${world.active ? ' active' : ''}">
        <label class="choice-cell"><input type="radio" name="active-world" value="${escapeAttribute(world.name)}" ${world.active ? 'checked' : ''}><i></i></label>
        <div class="selection-name"><strong>${escapeHtml(world.name)}</strong><small>${world.active ? '当前加载世界' : `更新于 ${new Date(world.modifiedAt).toLocaleString()}`}</small></div>
        ${world.active ? '<span class="active-tag">当前</span>' : '<span></span>'}
        <label class="check-cell"><input type="checkbox" data-world-export value="${escapeAttribute(world.name)}" checked><i></i></label>
      </div>`).join('');
  }

  const modsList = $('#mods-list');
  if (!state.resources.mods.entries.length) {
    modsList.className = 'selection-list empty-state';
    modsList.textContent = '当前没有模组';
  } else {
    modsList.className = 'selection-list';
    modsList.innerHTML = state.resources.mods.entries.map((mod) => `
      <div class="selection-row${mod.enabled ? '' : ' disabled-resource'}">
        <label class="check-cell"><input type="checkbox" data-mod-enabled value="${escapeAttribute(mod.name)}" ${mod.enabled ? 'checked' : ''}><i></i></label>
        <div class="selection-name"><strong>${escapeHtml(mod.name)}</strong><small>${humanSize(mod.size)} · ${mod.enabled ? '已启用' : '已禁用'}</small></div>
        <span class="state-tag ${mod.enabled ? 'enabled' : ''}">${mod.enabled ? 'ON' : 'OFF'}</span>
        <label class="check-cell"><input type="checkbox" data-mod-export value="${escapeAttribute(mod.name)}" checked><i></i></label>
      </div>`).join('');
  }

  const serverWorlds = $('#server-world-selection');
  serverWorlds.innerHTML = state.resources.worlds.length
    ? state.resources.worlds.map((world) => `<label title="${world.active ? '当前世界必须包含在完整服务器导出中' : ''}"><input type="checkbox" data-server-world value="${escapeAttribute(world.name)}" checked ${world.active ? 'disabled' : ''}><span>${escapeHtml(world.name)}${world.active ? ' · 当前' : ''}</span></label>`).join('')
    : '<span class="muted">没有可导出的世界</span>';
}

function setLabCheck(id, stateName) {
  const element = $(id);
  element.className = stateName;
  element.textContent = stateName === 'pass' ? '✓' : stateName === 'fail' ? '×' : '·';
}

function renderModLab() {
  const lab = state.modLab;
  if (!lab) return;
  const manifest = lab.manifest;
  if (manifest) {
    $('#lab-name').textContent = `${manifest.name} v${manifest.version}`;
    $('#lab-description').textContent = manifest.description;
  }

  setLabCheck('#lab-build-check', lab.available ? 'pass' : 'fail');
  $('#lab-build-detail').textContent = lab.available ? 'JAR 与 Fabric API 已通过镜像构建' : (lab.error || '构建产物缺失');

  const loaderReady = Boolean(lab.fabric?.loaderReady);
  setLabCheck('#lab-loader-check', loaderReady ? 'pass' : 'fail');
  $('#lab-loader-detail').textContent = loaderReady ? lab.fabric.launcher : '未发现 fabric-server-launch.jar';

  const version = lab.fabric?.detectedVersion;
  const versionCompatible = lab.fabric?.versionCompatible;
  setLabCheck('#lab-version-check', versionCompatible === false ? 'fail' : version ? 'pass' : 'unknown');
  $('#lab-version-detail').textContent = version
    ? `检测到 ${version} · 目标 ${manifest?.minecraft || '1.21.11'}`
    : `尚无启动日志可供识别 · 目标 ${manifest?.minecraft || '1.21.11'}`;

  setLabCheck('#lab-install-check', lab.installed ? (lab.enabled ? 'pass' : 'unknown') : 'fail');
  $('#lab-install-detail').textContent = lab.installed ? (lab.enabled ? '已安装并启用' : '已安装但停用') : '尚未挂载到 mods/';

  const readiness = $('#lab-ready');
  readiness.className = `readiness ${lab.ready ? 'ready' : 'unknown'}`;
  readiness.textContent = lab.ready ? '可以验证' : '尚未就绪';
  $('#lab-install').disabled = !lab.available || !loaderReady;
  $('#lab-install').textContent = lab.installed ? '重新挂载' : '挂载到服务器';
  $('#lab-toggle').disabled = !lab.installed;
  $('#lab-toggle').textContent = lab.enabled ? '停用模组' : '启用模组';
  $('#lab-test').disabled = !lab.ready;
}

function renderTasks() {
  const list = $('#task-list');
  if (!state.tasks.length) {
    list.className = 'task-list empty-state';
    list.textContent = '暂无任务';
    $('#metric-task').textContent = '—';
    $('#metric-task-detail').textContent = '暂无任务';
    return;
  }
  list.className = 'task-list';
  list.innerHTML = state.tasks.slice(0, 6).map((task) => `
    <div class="task-item ${task.status}">
      <strong>${escapeHtml(taskNames[task.type] || task.type)}</strong>
      <div><span>${escapeHtml(task.message)}</span><div class="mini-progress"><i style="width:${task.progress}%"></i></div></div>
      <small>${new Date(task.createdAt).toLocaleString()}</small>
    </div>`).join('');
  const latest = state.tasks[0];
  $('#metric-task').textContent = latest.status === 'running' ? `${latest.progress}%` : ({ completed: '完成', failed: '失败', queued: '等待' }[latest.status] || latest.status);
  $('#metric-task-detail').textContent = latest.message;
}

function renderSnapshots() {
  const list = $('#snapshot-list');
  if (!state.snapshots.length) {
    list.className = 'snapshot-list empty-state';
    list.textContent = '还没有快照';
    return;
  }
  list.className = 'snapshot-list';
  list.innerHTML = state.snapshots.map((snapshot, index) => `
    <div class="snapshot-row">
      <div class="snapshot-name"><strong>${escapeHtml(snapshot.name)}</strong><small>${index === 0 ? '最新快照' : (snapshot.tiers || []).map((tier) => ({hourly:'小时',daily:'每日',weekly:'每周',monthly:'每月',manual:'手动',latest:'最新'}[tier] || tier)).join(' · ') || '历史快照'}</small></div>
      <small>${new Date(snapshot.createdAt).toLocaleString()}</small>
      <small>${humanSize(snapshot.size)}</small>
      <div class="snapshot-actions">
        <a class="button ghost" href="/api/snapshots/${encodeURIComponent(snapshot.name)}/download">下载</a>
        <button class="button ghost" data-restore="${escapeAttribute(snapshot.name)}">恢复</button>
        <button class="button danger" data-delete="${escapeAttribute(snapshot.name)}">删除</button>
      </div>
    </div>`).join('');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
}
function escapeAttribute(value) { return escapeHtml(value); }

async function refreshAll() {
  if (!state.authenticated) return;
  try {
    const payload = await api('/api/status');
    state.status = payload.server;
    state.resources = payload.resources;
    state.modLab = payload.modLab;
    state.snapshots = payload.snapshots;
    state.tasks = payload.tasks;
    renderStatus();
    renderResources();
    renderModLab();
    renderTasks();
    renderSnapshots();
    await refreshLogs();
  } catch (error) {
    if (state.authenticated) console.warn(error);
  }
}

async function refreshLogs() {
  const payload = await api(`/api/logs?after=${state.logId}`);
  if (!payload.entries.length) return;
  const output = $('#console-output');
  const nearBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 80;
  if (state.logId === 0) output.innerHTML = '';
  for (const entry of payload.entries) {
    state.logId = Math.max(state.logId, entry.id);
    const line = document.createElement('p');
    line.className = entry.stream;
    line.textContent = `[${new Date(entry.time).toLocaleTimeString()}] ${entry.line}`;
    output.append(line);
  }
  while (output.children.length > 2000) output.firstElementChild.remove();
  if (nearBottom) output.scrollTop = output.scrollHeight;
}

async function action(path, success) {
  try {
    await api(path, { method: 'POST', body: {} });
    toast(success);
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

function switchView(name) {
  $$('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${name}`));
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === name));
  const titles = { overview: '运行总览', data: '世界与模组', lab: '模组实验室', snapshots: '快照时间线', console: '实时控制台', settings: '运行设置' };
  $('#page-title').textContent = titles[name];
  if (name === 'settings') loadConfig();
}

async function createSnapshot(reason = 'manual') {
  try {
    await api('/api/snapshots', { method: 'POST', body: { reason } });
    toast('快照任务已经开始');
    switchView('snapshots');
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function uploadAndImport() {
  const file = state.selectedFile;
  if (!file) return;
  const button = $('#upload-import');
  button.disabled = true;
  $('#upload-progress').classList.remove('hidden');
  try {
    const upload = await api('/api/uploads', { method: 'POST', body: { name: file.name, size: file.size } });
    for (let index = 0; index < upload.chunks; index += 1) {
      const start = index * upload.chunkSize;
      const chunk = file.slice(start, Math.min(file.size, start + upload.chunkSize));
      await api(`/api/uploads/${upload.id}/chunks/${index}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk
      });
      const percent = Math.round(((index + 1) / upload.chunks) * 100);
      $('#upload-percent').textContent = `${percent}%`;
      $('#upload-bar').style.width = `${percent}%`;
      $('#upload-detail').textContent = `${humanSize(Math.min(file.size, start + chunk.size))} / ${humanSize(file.size)}`;
    }
    await api(`/api/uploads/${upload.id}/complete`, { method: 'POST', body: {} });
    await api('/api/imports', { method: 'POST', body: { uploadId: upload.id, startAfter: $('#start-after-import').checked } });
    toast('上传完成，正在校验和导入');
    state.selectedFile = null;
    switchView('overview');
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function uploadFile(file, progress) {
  const upload = await api('/api/uploads', { method: 'POST', body: { name: file.name, size: file.size } });
  for (let index = 0; index < upload.chunks; index += 1) {
    const start = index * upload.chunkSize;
    const chunk = file.slice(start, Math.min(file.size, start + upload.chunkSize));
    await api(`/api/uploads/${upload.id}/chunks/${index}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: chunk
    });
    progress(Math.min(file.size, start + chunk.size), file.size);
  }
  await api(`/api/uploads/${upload.id}/complete`, { method: 'POST', body: {} });
  return upload.id;
}

function updateResourceProgress(kind, name, loaded, total) {
  const percent = Math.round((loaded / total) * 100);
  $(`#${kind}-progress`).classList.remove('hidden');
  $(`#${kind}-progress-name`).textContent = name;
  $(`#${kind}-percent`).textContent = `${percent}%`;
  $(`#${kind}-bar`).style.width = `${percent}%`;
  $(`#${kind}-detail`).textContent = `${humanSize(loaded)} / ${humanSize(total)}`;
}

async function importWorld() {
  if (!state.worldFile) return;
  const button = $('#import-world');
  button.disabled = true;
  try {
    const name = $('#world-name').value.trim();
    if (!name) throw new Error('请填写导入后的世界名称');
    if (state.resources?.worlds.some((world) => world.name === name)
      && !confirm(`世界 ${name} 已存在。继续会先创建安全快照，然后替换这个世界，确定继续吗？`)) {
      button.disabled = false;
      return;
    }
    const uploadId = await uploadFile(state.worldFile, (loaded, total) => {
      updateResourceProgress('world', state.worldFile.name, loaded, total);
    });
    await api('/api/resources/world/import', { method: 'POST', body: { uploadId, name, startAfter: true } });
    toast(`世界上传完成，正在安装并切换到 ${name}`);
    state.worldFile = null;
    $('#world-file').value = '';
    $('#world-name').value = '';
    $('#world-file-label').textContent = '选择世界压缩包';
    switchView('overview');
    await refreshAll();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

function checkedValues(selector) {
  return $$(selector).filter((input) => input.checked).map((input) => input.value);
}

function downloadSelection(kind, names) {
  if (!names.length) return toast('请至少勾选一项', true);
  const search = new URLSearchParams();
  names.forEach((name) => search.append('name', name));
  window.location.assign(`/api/resources/${kind}/export?${search}`);
}

async function switchWorld() {
  const selected = $('input[name="active-world"]:checked');
  if (!selected) return toast('请选择要启动的世界', true);
  if (selected.value === state.resources?.world.name) return toast('这个世界已经是当前世界');
  try {
    await api('/api/resources/world/switch', { method: 'POST', body: { name: selected.value, startAfter: true } });
    toast(`正在切换并启动世界 ${selected.value}`);
    switchView('overview');
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function saveMods() {
  try {
    const names = checkedValues('[data-mod-enabled]');
    await api('/api/resources/mods/enabled', { method: 'PUT', body: { names, startAfter: true } });
    toast('正在保存模组启用状态并重启服务器');
    switchView('overview');
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function importMods() {
  if (!state.modFiles.length) return;
  const button = $('#import-mods');
  button.disabled = true;
  try {
    const total = state.modFiles.reduce((sum, file) => sum + file.size, 0);
    let completed = 0;
    const uploadIds = [];
    for (const file of state.modFiles) {
      const uploadId = await uploadFile(file, (loaded) => {
        updateResourceProgress('mods', `正在上传 ${file.name}`, completed + loaded, total);
      });
      uploadIds.push(uploadId);
      completed += file.size;
    }
    await api('/api/resources/mods/import', { method: 'POST', body: { uploadIds, startAfter: true } });
    toast('模组上传完成，正在安装并重启服务器');
    state.modFiles = [];
    $('#mods-file').value = '';
    $('#mods-file-label').textContent = '选择一个或多个模组';
    switchView('overview');
    await refreshAll();
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function installLabMod() {
  if (!state.modLab?.fabric?.loaderReady) return toast(`请先导入 Minecraft ${state.modLab?.manifest?.minecraft || '1.21.11'} Fabric 服务端`, true);
  if (!confirm('挂载挂机挖矿模组？系统会安全停止服务器、创建快照、安装模组与 Fabric API，然后重新启动。')) return;
  try {
    await api('/api/mod-lab/install', { method: 'POST', body: { startAfter: true } });
    toast('挂载任务已经开始');
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function toggleLabMod() {
  const enabled = !state.modLab?.enabled;
  if (!confirm(`${enabled ? '启用' : '停用'}挂机挖矿模组并重启服务器？`)) return;
  try {
    await api('/api/mod-lab/enabled', { method: 'PUT', body: { enabled, startAfter: true } });
    toast(`${enabled ? '启用' : '停用'}任务已经开始`);
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function testLabMod() {
  if (!confirm('启动验证会重启 Minecraft，并在控制台中等待模组就绪标记。继续吗？')) return;
  try {
    await api('/api/mod-lab/test', { method: 'POST', body: {} });
    toast('正在重启并验证挂机挖矿模组');
    await refreshAll();
  } catch (error) { toast(error.message, true); }
}

async function loadConfig() {
  try {
    state.config = await api('/api/config');
    $('#memory-min').value = state.config.server.memoryMin;
    $('#memory-max').value = state.config.server.memoryMax;
    $('#launcher-jar').value = state.config.server.launcherJar;
    $('#java-args').value = state.config.server.javaArgs.join('\n');
    $('#auto-start').checked = state.config.server.autoStart;
    $('#snapshot-enabled').checked = state.config.snapshots.enabled;
    $('#snapshot-hourly').value = state.config.snapshots.retention.hourly;
    $('#snapshot-daily').value = state.config.snapshots.retention.daily;
    $('#snapshot-weekly').value = state.config.snapshots.retention.weekly;
    $('#snapshot-monthly').value = state.config.snapshots.retention.monthly;
    $('#snapshot-manual').value = state.config.snapshots.retention.manual;
    $('#snapshot-pause').value = state.config.snapshots.pauseSeconds;
  } catch (error) { toast(error.message, true); }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    showApp();
  } catch (error) { $('#login-error').textContent = error.message; }
});

$$('[data-view]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
$$('[data-view-link]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.viewLink)));
$('#logout').addEventListener('click', async () => { await api('/api/logout', { method: 'POST', body: {} }); showLogin(); });
$$('[data-shutdown-launcher]').forEach((button) => button.addEventListener('click', async () => {
  if (!confirm('停止整个启动器？Minecraft 和当前网页都会关闭，之后需要运行 ./start.sh 才能再次启动。')) return;
  try {
    await api('/api/system/shutdown', { method: 'POST', body: {} });
    if (state.polling) clearInterval(state.polling);
    state.polling = null;
    $('#app').classList.add('hidden');
    $('#shutdown-screen').classList.remove('hidden');
  } catch (error) { toast(error.message, true); }
}));
$('#start-server').addEventListener('click', () => action('/api/server/start', '服务器正在启动'));
$('#stop-server').addEventListener('click', () => action('/api/server/stop', '服务器已安全停止'));
$('#restart-server').addEventListener('click', () => action('/api/server/restart', '服务器正在重新启动'));
$('#quick-toggle').addEventListener('click', () => action(state.status?.state === 'running' ? '/api/server/stop' : '/api/server/start', '操作已执行'));
$('#quick-snapshot').addEventListener('click', () => createSnapshot('manual'));
$('#new-snapshot').addEventListener('click', () => createSnapshot('manual'));
$('#lab-install').addEventListener('click', installLabMod);
$('#lab-toggle').addEventListener('click', toggleLabMod);
$('#lab-test').addEventListener('click', testLabMod);

$('#archive-file').addEventListener('change', (event) => {
  state.selectedFile = event.target.files[0] || null;
  $('#upload-import').disabled = !state.selectedFile;
  if (state.selectedFile) {
    $('#archive-file-label').textContent = state.selectedFile.name;
    $('#upload-progress').classList.remove('hidden');
    $('#upload-name').textContent = state.selectedFile.name;
    $('#upload-detail').textContent = humanSize(state.selectedFile.size);
    $('#upload-percent').textContent = '0%';
    $('#upload-bar').style.width = '0%';
  }
});
$('#upload-import').addEventListener('click', uploadAndImport);

$('#world-file').addEventListener('change', (event) => {
  state.worldFile = event.target.files[0] || null;
  $('#import-world').disabled = !state.worldFile;
  $('#world-file-label').textContent = state.worldFile ? state.worldFile.name : '选择世界压缩包';
  if (state.worldFile && !$('#world-name').value) {
    $('#world-name').value = state.worldFile.name.replace(/\.(?:tar\.gz|mcpack|tgz|zip)$/i, '').replace(/[^\p{L}\p{N}._-]+/gu, '-');
  }
});
$('#mods-file').addEventListener('change', (event) => {
  state.modFiles = [...event.target.files];
  $('#import-mods').disabled = state.modFiles.length === 0;
  $('#mods-file-label').textContent = state.modFiles.length
    ? `${state.modFiles.length} 个文件 · ${humanSize(state.modFiles.reduce((sum, file) => sum + file.size, 0))}`
    : '选择一个或多个模组';
});
$('#import-world').addEventListener('click', importWorld);
$('#import-mods').addEventListener('click', importMods);
$('#switch-world').addEventListener('click', switchWorld);
$('#gameplay-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const required = $('#xbox-auth-required').checked;
    if (!required && !confirm('关闭 Xbox 正版验证会允许未经 Xbox 验证的 Bedrock 身份进入。仍要关闭吗？')) return;
    await api('/api/resources/gameplay', {
      method: 'PUT',
      body: { difficulty: $('#world-difficulty').value, xboxAuthenticationRequired: required }
    });
    toast('联机设置已保存；世界难度已经生效');
    state.resourceSignature = '';
    await refreshAll();
  } catch (error) { toast(error.message, true); }
});
$('#export-worlds').addEventListener('click', () => downloadSelection('worlds', checkedValues('[data-world-export]')));
$('#save-mods').addEventListener('click', saveMods);
$('#export-mods').addEventListener('click', () => downloadSelection('mods', checkedValues('[data-mod-export]')));
$('#export-server').addEventListener('click', () => downloadSelection('server', checkedValues('[data-server-world]')));

$('#snapshot-list').addEventListener('click', async (event) => {
  const restore = event.target.closest('[data-restore]');
  const remove = event.target.closest('[data-delete]');
  try {
    if (restore && confirm(`恢复 ${restore.dataset.restore}？当前服务器会停止，并先创建救援快照。`)) {
      await api(`/api/snapshots/${encodeURIComponent(restore.dataset.restore)}/restore`, { method: 'POST', body: { startAfter: true } });
      toast('恢复任务已经开始');
    }
    if (remove && confirm(`永久删除 ${remove.dataset.delete}？`)) {
      await api(`/api/snapshots/${encodeURIComponent(remove.dataset.delete)}`, { method: 'DELETE' });
      toast('快照已删除');
    }
    await refreshAll();
  } catch (error) { toast(error.message, true); }
});

$('#command-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#command-input');
  const command = input.value.trim();
  if (!command) return;
  try {
    await api('/api/server/command', { method: 'POST', body: { command } });
    input.value = '';
  } catch (error) { toast(error.message, true); }
});
$('#clear-console').addEventListener('click', () => { $('#console-output').innerHTML = '<p class="system">显示已清空，新的日志会继续出现。</p>'; });

$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const current = state.config || await api('/api/config');
    const next = {
      ...current,
      server: {
        ...current.server,
        memoryMin: $('#memory-min').value.trim(),
        memoryMax: $('#memory-max').value.trim(),
        launcherJar: $('#launcher-jar').value.trim(),
        javaArgs: $('#java-args').value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
        autoStart: $('#auto-start').checked
      },
      snapshots: {
        ...current.snapshots,
        enabled: $('#snapshot-enabled').checked,
        intervalMinutes: 60,
        retention: {
          hourly: Number($('#snapshot-hourly').value),
          daily: Number($('#snapshot-daily').value),
          weekly: Number($('#snapshot-weekly').value),
          monthly: Number($('#snapshot-monthly').value),
          manual: Number($('#snapshot-manual').value)
        },
        pauseSeconds: Number($('#snapshot-pause').value)
      }
    };
    state.config = await api('/api/config', { method: 'PUT', body: next });
    toast('设置已保存，内存和 JAR 设置会在下次启动时生效');
  } catch (error) { toast(error.message, true); }
});

const session = await api('/api/session').catch(() => ({ authenticated: false }));
if (session.authenticated) showApp(); else showLogin();
