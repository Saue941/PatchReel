export function createPlayer(root, model, options = {}) {
  const paths = {
    play: '<path d="m9 5 12 7-12 7z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M9 5v14m6-14v14" stroke-width="2.8"/>',
    prev: '<path d="M6 6v12m12-12-8 6 8 6z"/>',
    next: '<path d="M18 6v12M6 6l8 6-8 6z"/>',
    file: '<path d="M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9zm0 0v6h6M8 13h8m-8 4h5"/>',
    edit: '<path d="m14 6 4 4M5 19l4-.8L19 8a2.8 2.8 0 0 0-4-4L5 14z"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  root.innerHTML = `
    <section class="annotation" aria-label="当前讲解">
      <div class="annotation-main"><div class="step-label" aria-live="polite"></div>
        <div class="note-slot"></div>
      </div>
      ${options.editable ? `<button type="button" class="subtle edit-steps">${icon('list')}<span>编辑步骤</span></button>` : ''}
    </section>
    <section class="canvas" aria-label="代码画布">
      <header class="canvas-bar"><div class="file-picker">${icon('file')}<select aria-label="选择文件"></select></div>
        <div class="file-stats" aria-label="文件增删统计"></div></header>
      <div class="pick-bar" hidden><span></span><button type="button" class="subtle cancel-pick">取消</button><button type="button" class="primary confirm-pick" disabled>添加这一步</button></div>
      <div class="code-scroll" tabindex="0" aria-label="变更代码"><div class="code-sheet"></div></div>
    </section>
    <div class="player glass" aria-label="讲解播放器">
      <div class="player-buttons">
        <button type="button" class="icon-button prev" aria-label="上一步" title="上一步（←）">${icon('prev')}</button>
        <button type="button" class="icon-button play" aria-label="播放" title="播放（空格）">${icon('play')}</button>
        <button type="button" class="icon-button next" aria-label="下一步" title="下一步（→）">${icon('next')}</button>
      </div>
      <div class="timeline" role="group" aria-label="讲解进度"><div class="track"><div class="track-fill"></div></div><div class="segments"></div></div>
      <span class="player-count" aria-hidden="true"></span>
    </div>`;
  const get = selector => root.querySelector(selector);
  const scroller = get('.code-scroll');
  const sheet = get('.code-sheet');
  const select = get('select');
  const note = get('.note-slot');
  const segments = get('.segments');
  const playButton = get('.play');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const duration = 3800;
  let index = Math.max(0, Math.min(options.initialIndex ?? 0, model.steps.length - 1));
  let fileIndex = model.steps[index]?.file ?? 0;
  let shownFile;
  let playing = false;
  let ended = false;
  let elapsed = 0;
  let frame;
  let playStart;
  let highlightTimer;
  let picking = false;
  let selection;
  let browsing = false;
  let stats;
  let rowGroups = [];

  const number = value => String(value).padStart(2, '0');
  const current = () => model.steps[index];
  const makeButton = (className, label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    return button;
  };

  function drawFile() {
    if (shownFile === fileIndex) return;
    shownFile = fileIndex;
    select.value = fileIndex;
    const file = model.files[fileIndex];
    const fragment = document.createDocumentFragment();
    let added = 0;
    let removed = 0;
    rowGroups = [];
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const section = document.createElement('div');
      section.className = 'hunk';
      const heading = document.createElement('div');
      heading.className = 'hunk-heading';
      const first = hunk.rows[0];
      const line = first.new ?? first.old;
      heading.textContent = `第 ${line} 行附近${hunk.label ? '  ·  ' + hunk.label : ''}`;
      section.append(heading);
      const rows = [];
      for (const [rowIndex, row] of hunk.rows.entries()) {
        const element = document.createElement('div');
        element.className = 'code-row';
        element.dataset.hunk = hunkIndex;
        element.dataset.row = rowIndex;
        if (row.mark === '+') {
          element.classList.add('added');
          added++;
        }
        if (row.mark === '-') {
          element.classList.add('removed');
          removed++;
        }
        const old = document.createElement('span');
        const next = document.createElement('span');
        const sign = document.createElement('span');
        const code = document.createElement('code');
        old.textContent = row.old ?? '';
        next.textContent = row.new ?? '';
        sign.textContent = row.mark === '-' ? '−' : row.mark;
        old.className = next.className = 'line-number';
        sign.className = 'line-sign';
        code.textContent = row.text;
        element.append(old, next, sign, code);
        section.append(element);
        rows.push(element);
      }
      rowGroups.push(rows);
      fragment.append(section);
    }
    sheet.replaceChildren(fragment);
    scroller.scrollTo(0, 0);
    stats.replaceChildren();
    for (const [className, label] of [['added-count', '+' + added], ['removed-count', '−' + removed]]) {
      const stat = document.createElement('span');
      stat.className = className;
      stat.textContent = label;
      stats.append(stat);
    }
    options.onFile?.(file.path);
  }

  function highlight(locate) {
    clearTimeout(highlightTimer);
    for (const row of sheet.querySelectorAll('.focus-row')) row.classList.remove('focus-row', 'focus-start', 'focus-end');
    const step = current();
    if (!step || step.file !== fileIndex || picking || browsing) return;
    const group = rowGroups[step.hunk];
    const rows = group?.slice(step.start, step.end + 1);
    if (!rows?.length) return;
    const anchor = step.start <= 3 ? rows[0].parentElement : group[step.start - 3];
    const top = Math.max(0, anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop);
    const animate = locate && !reduced.matches && Math.abs(scroller.scrollTop - top) > 30;
    if (locate) scroller.scrollTo({ top, left: 0, behavior: animate ? 'smooth' : 'instant' });
    const paint = () => {
      for (const row of rows) row.classList.add('focus-row');
      rows[0].classList.add('focus-start');
      rows.at(-1).classList.add('focus-end');
    };
    if (animate) highlightTimer = setTimeout(paint, 290);
    else paint();
  }

  function drawNote() {
    const step = current();
    get('.step-label').textContent = picking ? '选择代码' : browsing ? '浏览改动' : step ? `步骤 ${number(index + 1)} / ${number(model.steps.length)}` : '讲解草稿';
    note.replaceChildren();
    if (step && !picking && !browsing && options.editable) {
      const button = makeButton('note-title note-edit', '');
      const title = document.createElement('span');
      title.textContent = step.title;
      button.append(title);
      button.insertAdjacentHTML('beforeend', icon('edit'));
      button.setAttribute('aria-label', '编辑当前注释：' + step.title);
      button.title = '编辑当前注释';
      button.addEventListener('click', () => editNote(step));
      note.append(button);
      return;
    }
    const heading = document.createElement('h1');
    heading.className = 'note-title';
    heading.textContent = picking ? '为讲解添加代码片段' : browsing ? model.files[fileIndex].path : step?.title ?? '从代码中添加一步';
    note.append(heading);
  }

  function editNote(step) {
    pause();
    const form = document.createElement('form');
    form.className = 'note-form';
    const field = document.createElement('textarea');
    field.rows = 2;
    field.maxLength = 160;
    field.required = true;
    field.value = step.title;
    field.setAttribute('aria-label', '步骤注释');
    const save = makeButton('primary', '保存');
    save.type = 'submit';
    const cancel = makeButton('subtle', '取消');
    const close = () => {
      drawNote();
      get('.note-edit')?.focus();
    };
    cancel.addEventListener('click', close);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const title = field.value.trim();
      if (!title) {
        field.focus();
        return;
      }
      step.title = title;
      options.onChange?.(index);
      drawSegments();
      close();
    });
    field.addEventListener('keydown', event => {
      if (event.key === 'Escape') close();
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    const actions = document.createElement('div');
    actions.append(cancel, save);
    form.append(field, actions);
    note.replaceChildren(form);
    field.focus();
    field.select();
  }

  function drawSegments() {
    segments.replaceChildren();
    for (const [stepIndex, step] of model.steps.entries()) {
      const marker = makeButton('segment', '');
      marker.setAttribute('aria-label', `转到第 ${stepIndex + 1} 步：${step.title}`);
      marker.title = step.title;
      if (stepIndex === index && !browsing) marker.setAttribute('aria-current', 'step');
      marker.addEventListener('click', () => {
        go(stepIndex);
        segments.children[stepIndex]?.focus({ preventScroll: true });
      });
      segments.append(marker);
    }
    const count = model.steps.length;
    get('.player-count').textContent = `${number(count ? index + 1 : 0)} / ${number(count)}`;
    get('.prev').disabled = index === 0;
    get('.next').disabled = index >= count - 1;
    playButton.disabled = !count;
    const position = Math.max(0, index) + elapsed / duration;
    get('.track-fill').style.width = (count ? Math.min(position / count, 1) * 100 : 0) + '%';
  }

  function draw(locate = false) {
    drawFile();
    drawNote();
    drawSegments();
    highlight(locate);
  }

  function syncPlayButton() {
    const label = playing ? '暂停' : ended ? '重播' : '播放';
    playButton.setAttribute('aria-label', label);
    playButton.title = label + '（空格）';
    playButton.innerHTML = icon(playing ? 'pause' : 'play');
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    syncPlayButton();
  }

  function go(target) {
    if (target < 0 || target >= model.steps.length) return;
    if (picking) stopPicking();
    index = target;
    fileIndex = current().file;
    browsing = false;
    elapsed = 0;
    playStart = performance.now();
    ended = false;
    syncPlayButton();
    draw(true);
    options.onChange?.(index);
  }

  function tick(now) {
    if (!playing) return;
    elapsed = Math.min(now - playStart, duration);
    get('.track-fill').style.width = Math.min((index + elapsed / duration) / model.steps.length * 100, 100) + '%';
    if (elapsed >= duration) {
      if (index + 1 < model.steps.length) go(index + 1);
      else {
        ended = true;
        pause();
        return;
      }
    }
    frame = requestAnimationFrame(tick);
  }

  function toggle() {
    if (!model.steps.length) return;
    if (playing) {
      pause();
      return;
    }
    if (ended) go(0);
    else if (browsing || picking || note.querySelector('form')) go(index);
    playing = true;
    playStart = performance.now() - elapsed;
    syncPlayButton();
    frame = requestAnimationFrame(tick);
  }

  function stopPicking() {
    picking = false;
    selection = undefined;
    root.classList.remove('is-picking');
    get('.pick-bar').hidden = true;
    for (const row of sheet.querySelectorAll('.code-row')) {
      row.classList.remove('picked-row');
      row.removeAttribute('tabindex');
      row.removeAttribute('role');
      row.removeAttribute('aria-pressed');
    }
  }

  function drawPick() {
    const bar = get('.pick-bar');
    bar.hidden = !picking;
    bar.querySelector('span').textContent = selection
      ? '可选同一代码块中的另一行，扩大范围'
      : '点选代码行';
    get('.confirm-pick').disabled = !selection;
    for (const [hunk, rows] of rowGroups.entries()) {
      for (const [line, row] of rows.entries()) {
        const selected = selection?.hunk === hunk && line >= selection.start && line <= selection.end;
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-pressed', String(selected));
        row.classList.toggle('picked-row', selected);
      }
    }
  }

  function pickRow(row) {
    if (!picking || !row) return;
    const hunk = Number(row.dataset.hunk);
    const line = Number(row.dataset.row);
    const anchor = selection?.hunk === hunk ? selection.anchor : line;
    selection = { file: fileIndex, hunk, start: Math.min(line, anchor), end: Math.max(line, anchor), anchor };
    drawPick();
  }

  stats = get('.file-stats');
  for (const [i, file] of model.files.entries()) select.add(new Option(file.path, i));
  select.addEventListener('change', () => {
    const nextFile = Number(select.value);
    pause();
    if (!picking) {
      const first = model.steps.findIndex(step => step.file === nextFile);
      if (first !== -1) {
        go(first);
        return;
      }
    }
    browsing = true;
    selection = undefined;
    fileIndex = nextFile;
    draw();
    if (picking) drawPick();
  });
  get('.prev').addEventListener('click', () => go(index - 1));
  get('.next').addEventListener('click', () => go(index + 1));
  playButton.addEventListener('click', toggle);
  get('.timeline').addEventListener('click', event => {
    if (event.target.closest('button') || !model.steps.length) return;
    const box = segments.getBoundingClientRect();
    go(Math.max(0, Math.min(model.steps.length - 1, Math.floor((event.clientX - box.left) / box.width * model.steps.length))));
  });
  get('.edit-steps')?.addEventListener('click', () => {
    pause();
    options.onEditSteps?.();
  });
  get('.cancel-pick').addEventListener('click', () => {
    stopPicking();
    if (current()) go(index);
    else draw();
    get('.edit-steps')?.focus();
  });
  get('.confirm-pick').addEventListener('click', () => {
    if (!selection) return;
    const { file, hunk, start, end } = selection;
    stopPicking();
    options.onPick?.({ file, hunk, start, end });
  });
  sheet.addEventListener('click', event => pickRow(event.target.closest('.code-row')));
  const controller = new AbortController();
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.closest?.('input, select, textarea, [contenteditable]') || document.querySelector('dialog[open]')) return;
    if (picking && event.key === 'Escape') {
      get('.cancel-pick').click();
      return;
    }
    if (picking && event.target.closest?.('.code-row') && [' ', 'Enter'].includes(event.key)) {
      event.preventDefault();
      pickRow(event.target.closest('.code-row'));
      return;
    }
    if (picking || !model.steps.length) return;
    if (![' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (event.key === ' ' && event.target.closest?.('button')) return;
    event.preventDefault();
    if (event.key === ' ') toggle();
    if (event.key === 'ArrowLeft') go(index - 1);
    if (event.key === 'ArrowRight') go(index + 1);
    if (event.key === 'Home') go(0);
    if (event.key === 'End') go(model.steps.length - 1);
  }, { signal: controller.signal });
  draw(true);

  return {
    index: () => index,
    pause,
    go,
    destroy() {
      pause();
      clearTimeout(highlightTimer);
      controller.abort();
    },
    refresh(target = index) {
      pause();
      if (model.steps.length) go(Math.min(target, model.steps.length - 1));
      else {
        index = 0;
        elapsed = 0;
        ended = false;
        syncPlayButton();
        draw();
        options.onChange?.(index);
      }
    },
    startPicking() {
      pause();
      picking = true;
      root.classList.add('is-picking');
      drawNote();
      drawPick();
      highlight(false);
      const first = current() && fileIndex === current().file ? rowGroups[current().hunk][current().start] : rowGroups[0][0];
      first.focus({ preventScroll: true });
    }
  };
}
