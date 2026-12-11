import { basename, describeRange, exportExcerpt, makeDraft, parseDiff, titleFor } from './diff.mjs';
import { createPlayer } from './player.mjs';

const $ = id => document.getElementById(id);
const draftKey = 'patchreel.draft.v1';
const appearanceKey = 'patchreel.appearance.v1';
const maxSize = 2 * 1024 * 1024;
const importDialog = $('import-dialog');
const stepsDialog = $('steps-dialog');
const exportDialog = $('export-dialog');
let rawDiff;
let model;
let player;
let exportModel;
let nextImport = 0;
let statusTimer;

function recall(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function setAppearance(value) {
  document.documentElement.dataset.appearance = value;
  const glass = value === 'glass';
  const name = glass ? '玻璃' : '纯色';
  const next = glass ? '纯色' : '玻璃';
  $('appearance').querySelector('span').textContent = name;
  $('appearance').setAttribute('aria-label', `外观：${name}，切换为${next}`);
  $('appearance').title = `外观：${name}，切换为${next}`;
}

setAppearance(recall(appearanceKey) === 'solid' ? 'solid' : 'glass');
$('appearance').addEventListener('click', () => {
  const value = document.documentElement.dataset.appearance === 'glass' ? 'solid' : 'glass';
  setAppearance(value);
  remember(appearanceKey, value);
});

function saveDraft(index, announce = false) {
  $('open-export').disabled = !model.steps.length;
  const saved = remember(draftKey, JSON.stringify({ diff: rawDiff, steps: model.steps, index }));
  clearTimeout(statusTimer);
  if (!saved) {
    $('draft-status').textContent = '浏览器无法保存草稿';
    return;
  }
  if (announce) $('draft-status').textContent = '草稿已自动保存';
  statusTimer = setTimeout(() => { $('draft-status').textContent = ''; }, 2200);
}

function openPreview(diff, files, steps, index = 0) {
  player?.destroy();
  rawDiff = diff;
  model = { files, steps };
  $('home').hidden = true;
  $('workspace').hidden = false;
  player = createPlayer($('preview'), model, {
    initialIndex: index,
    editable: true,
    onFile(path) {
      $('current-file').textContent = basename(path);
      $('current-file').title = path;
    },
    onChange: index => saveDraft(index, true),
    onEditSteps: () => {
      drawSteps();
      stepsDialog.showModal();
    },
    onPick(selection) {
      const file = files[selection.file];
      const rows = file.hunks[selection.hunk].rows.slice(selection.start, selection.end + 1);
      model.steps.push({ ...selection, title: titleFor(file, rows) });
      player.refresh(model.steps.length - 1);
      $('preview').querySelector('.note-edit')?.focus({ preventScroll: true });
    }
  });
  saveDraft(player.index(), true);
}

function clearError() {
  $('import-error').hidden = true;
  $('diff-input').removeAttribute('aria-invalid');
}

function openImport(reset = true) {
  player?.pause();
  if (importDialog.open) return;
  if (reset) $('diff-input').value = '';
  clearError();
  importDialog.showModal();
}

function showError(message) {
  openImport(false);
  $('import-error').textContent = message;
  $('import-error').hidden = false;
  $('diff-input').setAttribute('aria-invalid', 'true');
}

function loadDiff(diff) {
  if (new Blob([diff]).size > maxSize) throw new Error('此 diff 超过 2 MiB。请按文件拆分后导入。');
  const files = parseDiff(diff);
  const steps = makeDraft(files);
  importDialog.close();
  openPreview(diff, files, steps);
  $('preview').querySelector('.play').focus({ preventScroll: true });
}

function tryDiff(diff) {
  try {
    loadDiff(diff);
  } catch (error) {
    showError(error.message);
  }
}

async function loadFile(file) {
  if (!file) return;
  const ticket = ++nextImport;
  try {
    if (!/\.(?:patch|diff)$/i.test(file.name)) throw new Error('请选择 .patch 或 .diff 文件，或在上方粘贴 unified diff。');
    if (file.size > maxSize) throw new Error('此文件超过 2 MiB。请按文件拆分后导入。');
    const diff = await file.text();
    if (ticket !== nextImport) return;
    $('diff-input').value = diff;
    loadDiff(diff);
  } catch (error) {
    if (ticket === nextImport) showError(error.message);
  }
}

for (const button of document.querySelectorAll('[data-import]')) button.addEventListener('click', () => openImport());
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());

$('import-form').addEventListener('submit', event => {
  event.preventDefault();
  ++nextImport;
  tryDiff($('diff-input').value);
});
$('diff-input').addEventListener('input', clearError);
$('patch-file').addEventListener('change', event => {
  loadFile(event.target.files[0]);
  event.target.value = '';
});
$('example').addEventListener('click', async () => {
  const ticket = ++nextImport;
  const button = $('example');
  button.disabled = true;
  try {
    const response = await fetch('assets/retry.patch');
    if (!response.ok) throw new Error('示例暂时无法加载。请刷新页面，或导入自己的 diff。');
    const diff = await response.text();
    if (ticket === nextImport) loadDiff(diff);
  } catch (error) {
    if (ticket === nextImport) showError(error.message);
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('paste', event => {
  if ($('home').hidden || importDialog.open || event.target.closest?.('textarea, input, [contenteditable]')) return;
  const diff = event.clipboardData.getData('text/plain');
  if (!/^diff |^--- |^@@ /m.test(diff)) return;
  event.preventDefault();
  ++nextImport;
  $('diff-input').value = diff;
  tryDiff(diff);
});

let hoverDepth = 0;
const hasFile = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
function clearDrop() {
  hoverDepth = 0;
  $('drop-overlay').hidden = true;
  importDialog.classList.remove('drop-active');
}
document.addEventListener('dragenter', event => {
  if (!hasFile(event)) return;
  event.preventDefault();
  hoverDepth++;
  $('drop-overlay').hidden = importDialog.open;
  importDialog.classList.toggle('drop-active', importDialog.open);
});
document.addEventListener('dragleave', () => {
  if (hoverDepth && --hoverDepth === 0) clearDrop();
});
document.addEventListener('dragover', event => {
  if (!hasFile(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('drop', event => {
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  event.preventDefault();
  clearDrop();
  if (files.length > 1) {
    showError('请一次导入一个 .patch 或 .diff 文件。');
    return;
  }
  loadFile(files[0]);
});

function button(label, className, action, accessible = label) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.className = className;
  element.setAttribute('aria-label', accessible);
  element.addEventListener('click', action);
  return element;
}

function drawSteps(focusIndex, focusAction) {
  const list = $('steps-list');
  list.replaceChildren();
  if (!model.steps.length) {
    const row = document.createElement('li');
    row.className = 'dialog-copy';
    row.textContent = '还没有讲解步骤。可以从代码中点选添加。';
    list.append(row);
    $('add-step').focus();
    return;
  }
  for (const [index, step] of model.steps.entries()) {
    const row = document.createElement('li');
    const title = button(step.title, 'subtle step-jump', () => {
      stepsDialog.close();
      player.go(index);
      $('preview').querySelector('.note-edit')?.focus({ preventScroll: true });
    });
    if (index === player.index()) title.setAttribute('aria-current', 'step');
    const controls = document.createElement('div');
    controls.className = 'step-controls';
    const earlier = button('↑', 'icon-button', () => moveStep(index, -1), `上移第 ${index + 1} 步`);
    const later = button('↓', 'icon-button', () => moveStep(index, 1), `下移第 ${index + 1} 步`);
    const remove = button('×', 'icon-button', () => {
      const current = model.steps[player.index()];
      model.steps.splice(index, 1);
      const preserved = model.steps.indexOf(current);
      player.refresh(preserved < 0 ? index : preserved);
      drawSteps(Math.min(index, model.steps.length - 1), 'remove');
    }, `删除第 ${index + 1} 步`);
    earlier.disabled = index === 0;
    later.disabled = index === model.steps.length - 1;
    controls.append(earlier, later, remove);
    row.append(title, controls);
    list.append(row);
    if (index === focusIndex) {
      const focus = { earlier, later, remove }[focusAction];
      (focus?.disabled ? title : focus ?? title).focus();
    }
  }
}

function moveStep(index, offset) {
  const current = model.steps[player.index()];
  const target = index + offset;
  [model.steps[index], model.steps[target]] = [model.steps[target], model.steps[index]];
  player.refresh(model.steps.indexOf(current));
  drawSteps(target, offset < 0 ? 'earlier' : 'later');
}

$('add-step').addEventListener('click', () => {
  stepsDialog.close();
  player.startPicking();
});

$('open-export').addEventListener('click', () => {
  player.pause();
  exportModel = exportExcerpt(model.files, model.steps);
  $('export-summary').textContent = `将导出 ${exportModel.files.length} 个文件中的代码和 ${exportModel.steps.length} 个步骤。下载后可直接在浏览器中离线打开。`;
  const list = $('export-list');
  list.replaceChildren();
  for (const [index, step] of exportModel.steps.entries()) {
    const file = exportModel.files[step.file];
    const hunk = file.hunks[step.hunk];
    const row = document.createElement('li');
    const order = document.createElement('span');
    order.className = 'export-order';
    order.textContent = String(index + 1).padStart(2, '0');
    const details = document.createElement('div');
    const path = document.createElement('p');
    path.className = 'export-file';
    path.textContent = `${file.path} · ${describeRange(hunk.rows.slice(step.start, step.end + 1))}`;
    const title = document.createElement('p');
    title.className = 'export-range';
    title.textContent = step.title;
    details.append(path, title);
    row.append(order, details);
    list.append(row);
  }
  exportDialog.showModal();
});

$('download').addEventListener('click', () => {
  const styles = Array.from($('app-style').sheet.cssRules, rule => rule.cssText).join('\n');
  const data = JSON.stringify(exportModel).replace(/</g, '\\u003c');
  const appearance = document.documentElement.dataset.appearance;
  const html = `<!doctype html>
<html lang="zh-CN" data-appearance="${appearance}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'">
<title>PatchReel · 代码讲解</title>
<style>${styles}</style>
</head>
<body>
<div class="workspace">
<header class="topbar glass"><div class="topbar-inner"><div class="brand">PatchReel</div><span class="top-file" id="current-file"></span></div></header>
<main id="preview" class="preview"></main>
</div>
<script>
const model = ${data};
(${createPlayer.toString()})(document.getElementById('preview'), model, { onFile(path) {
  const label = document.getElementById('current-file');
  label.textContent = path.split('/').at(-1);
  label.title = path;
}});
</script>
</body>
</html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'patchreel.html';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  exportDialog.close();
});

const saved = recall(draftKey);
if (saved) {
  try {
    const { diff, steps, index } = JSON.parse(saved);
    const files = parseDiff(diff);
    const valid = steps.filter(step => {
      const rows = files[step.file]?.hunks[step.hunk]?.rows;
      return rows && Number.isInteger(step.start) && Number.isInteger(step.end) &&
        step.start >= 0 && step.end >= step.start && step.end < rows.length && typeof step.title === 'string' && step.title.trim();
    });
    openPreview(diff, files, valid, Number.isInteger(index) ? index : 0);
  } catch {
    // A corrupt or old draft leaves the import screen available.
  }
}
