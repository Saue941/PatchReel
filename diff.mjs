function decodePath(value) {
  if (!value.startsWith('"')) return value.split('\t')[0];
  const quoted = value.match(/^"((?:[^"\\]|\\.)*)"/)?.[1];
  if (quoted === undefined) return value;
  const bytes = [];
  const encoder = new TextEncoder();
  for (const token of quoted.match(/\\[0-7]{3}|\\.|./gsu) ?? []) {
    if (/^\\[0-7]{3}$/.test(token)) {
      bytes.push(parseInt(token.slice(1), 8));
      continue;
    }
    const escaped = { '\\t': '\t', '\\n': '\n', '\\r': '\r' };
    bytes.push(...encoder.encode(escaped[token] ?? (token.startsWith('\\') ? token.slice(1) : token)));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const hunkPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:\s?(.*))?$/;

export function parseDiff(input) {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const files = [];
  let file;
  let gitPaths = false;
  for (let cursor = 0; cursor < lines.length; cursor++) {
    const line = lines[cursor];
    if (line.startsWith('diff --git ')) {
      gitPaths = true;
      file = undefined;
      continue;
    }
    if (line.startsWith('diff ') || line.startsWith('Index: ')) {
      gitPaths = false;
      file = undefined;
      continue;
    }
    if (line.startsWith('--- ') && lines[cursor + 1]?.startsWith('+++ ')) {
      const oldPath = decodePath(line.slice(4));
      const newPath = decodePath(lines[++cursor].slice(4));
      const path = newPath === '/dev/null' ? oldPath : newPath;
      const standardPrefixes = oldPath.startsWith('a/') && newPath.startsWith('b/');
      file = { path: gitPaths || standardPrefixes ? path.replace(/^[ab]\//, '') : path, hunks: [] };
      files.push(file);
      continue;
    }
    if (!file || !line.startsWith('@@')) continue;
    const header = line.match(hunkPattern);
    if (!header) throw new Error('无法读取代码块范围。请提供带有 @@ 行号标记的 unified diff。');
    let oldLine = Number(header[1]);
    let newLine = Number(header[3]);
    let oldCount = Number(header[2] ?? 1);
    let newCount = Number(header[4] ?? 1);
    const rows = [];
    while (oldCount > 0 || newCount > 0) {
      const raw = lines[++cursor];
      if (raw === '\\ No newline at end of file') continue;
      const mark = raw?.[0];
      if (![' ', '+', '-'].includes(mark)) throw new Error('代码块不完整。请复制完整的 diff，包括改动前后的上下文。');
      const row = { mark, text: raw.slice(1), old: null, new: null };
      if (mark !== '+') {
        row.old = oldLine++;
        oldCount--;
      }
      if (mark !== '-') {
        row.new = newLine++;
        newCount--;
      }
      if (oldCount < 0 || newCount < 0) throw new Error('代码块行数与 @@ 标记不符。请重新生成完整的 diff。');
      rows.push(row);
    }
    if (rows.length) file.hunks.push({ label: header[5]?.trim() ?? '', rows });
  }
  const playable = files.filter(item => item.hunks.some(hunk => hunk.rows.some(row => row.mark !== ' ')));
  if (!playable.length) throw new Error('没有找到可讲解的文本改动。请粘贴 git diff 的输出，或导入由 git diff / git format-patch 生成的 .patch 文件。');
  return playable;
}

export function basename(path) {
  return path.split('/').at(-1);
}

export function titleFor(file, rows) {
  const added = rows.filter(row => row.mark === '+');
  const removed = rows.filter(row => row.mark === '-');
  const name = basename(file.path);
  const test = added.map(row => row.text.match(/^\s*(?:it|test)\s*\(\s*['"`]([^'"`]{1,60})['"`]/)?.[1]).find(Boolean);
  if (test) return `新增测试「${test}」`;
  const declarations = /^\s*(?:(?:export|default|async|public|abstract|declare)\s+)*(?:function\*?\s+|def\s+|class\s+|interface\s+)([\w$]+)/;
  const declaration = added.map(row => row.text.match(declarations)?.[1]).find(Boolean);
  if (declaration && !removed.some(row => row.text.match(declarations)?.[1] === declaration)) return `${name} 新增 ${declaration} 定义`;
  if (added.length && removed.length) return `${name} 增加 ${added.length} 行、删除 ${removed.length} 行`;
  if (added.length) return `${name} 新增 ${added.length} 行`;
  if (removed.length) return `${name} 删除 ${removed.length} 行`;
  return `查看 ${name} 第 ${rows[0].new ?? rows[0].old} 行附近的代码`;
}

function priority(path) {
  if (/(^|\/)(?:dist|build|vendor|node_modules|\.next|coverage|target|generated)(?:\/|$)|(?:\.lock|\.min\.[^.]+|\.map|\.generated\.[^.]+)$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|Gemfile\.lock|bun\.lockb?)$/i.test(path)) return -45;
  if (/(?:^|\/)(?:tests?|specs?|__tests__|src|lib|app)(?:\/|$)|\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|vue|svelte|cs|cpp|c|h|php|sql)$/i.test(path)) return 16;
  return 0;
}

export function makeDraft(files) {
  const candidates = [];
  for (const [fileIndex, file] of files.entries()) {
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const changed = hunk.rows.flatMap((row, index) => row.mark === ' ' ? [] : [index]);
      const blocks = [];
      for (const index of changed) {
        const last = blocks.at(-1);
        if (last && index - last.end <= 4) last.end = index;
        else blocks.push({ start: index, end: index });
      }
      for (const { start, end } of blocks) {
        const rows = hunk.rows.slice(start, end + 1);
        const normalize = mark => rows.filter(row => row.mark === mark).map(row => row.text.replace(/\s/g, '')).join('');
        const substantive = normalize('+') !== normalize('-');
        const amount = rows.filter(row => row.mark !== ' ' && row.text.trim()).length;
        const context = Math.min(start, 4) + Math.min(hunk.rows.length - end - 1, 4) + rows.length - amount;
        const score = priority(file.path) + (substantive ? 38 : -30) + Math.min(amount, 16) + Math.min(context, 10);
        candidates.push({ file: fileIndex, hunk: hunkIndex, start, end, amount, substantive, score, title: titleFor(file, rows) });
      }
    }
  }
  const ranked = candidates.sort((a, b) => b.score - a.score);
  const worthwhile = ranked.filter(item => item.substantive && item.score >= 32);
  const changes = worthwhile.reduce((total, item) => total + item.amount, 0);
  const steps = changes <= 4 ? ranked.slice(0, 1) : worthwhile.slice(0, 3);
  return steps.sort((a, b) => a.file - b.file || a.hunk - b.hunk || a.start - b.start)
    .map(({ file, hunk, start, end, title }) => ({ file, hunk, start, end, title }));
}

export function describeRange(rows) {
  const start = rows[0];
  const end = rows.at(-1);
  const oldLines = rows.map(row => row.old).filter(line => line !== null);
  const newLines = rows.map(row => row.new).filter(line => line !== null);
  const range = (first, last) => first === last ? `第 ${first} 行` : `第 ${first}–${last} 行`;
  if (oldLines.length && newLines.length && rows.some(row => row.mark === '-') && rows.some(row => row.mark === '+')) {
    return `旧${range(oldLines[0], oldLines.at(-1))} · 新${range(newLines[0], newLines.at(-1))}`;
  }
  return range(start.new ?? start.old, end.new ?? end.old);
}

export function exportExcerpt(files, steps) {
  const excerptFiles = [];
  const excerptSteps = steps.map(step => ({ ...step }));
  for (const [fileIndex, file] of files.entries()) {
    const includedSteps = steps.map((step, index) => ({ step, index })).filter(({ step }) => step.file === fileIndex);
    if (!includedSteps.length) continue;
    const hunks = [];
    for (const [hunkIndex, hunk] of file.hunks.entries()) {
      const ranges = includedSteps.filter(({ step }) => step.hunk === hunkIndex).sort((a, b) => a.step.start - b.step.start);
      const excerpts = [];
      for (const entry of ranges) {
        const start = Math.max(0, entry.step.start - 4);
        const end = Math.min(hunk.rows.length - 1, entry.step.end + 4);
        const last = excerpts.at(-1);
        if (last && start <= last.end + 1) {
          last.end = Math.max(last.end, end);
          last.entries.push(entry);
        } else {
          excerpts.push({ start, end, entries: [entry] });
        }
      }
      for (const excerpt of excerpts) {
        for (const { step, index } of excerpt.entries) {
          Object.assign(excerptSteps[index], {
            file: excerptFiles.length, hunk: hunks.length,
            start: step.start - excerpt.start, end: step.end - excerpt.start
          });
        }
        hunks.push({ ...hunk, rows: hunk.rows.slice(excerpt.start, excerpt.end + 1) });
      }
    }
    excerptFiles.push({ ...file, hunks });
  }
  return { files: excerptFiles, steps: excerptSteps };
}
