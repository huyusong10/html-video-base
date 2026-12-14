import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileAtomic } from './file-output.mjs';

// 原目录混放作者文件和产物。候选映射只替换本次声明的目标，缺文件表示删除，禁止回落。
const overlay = process.env.HTML_VIDEO_CANDIDATES
  ? JSON.parse(fs.readFileSync(process.env.HTML_VIDEO_CANDIDATES, 'utf8')) : null;

export function mediaPath(file) {
  if (!overlay) return file;
  const rel = path.relative(overlay.videoDir, file);
  return overlay.files.includes(rel) ? path.join(overlay.stage, rel) : file;
}

export function subtitleRoot(dir) {
  return overlay && !path.relative(overlay.videoDir, dir) ? overlay.stage : dir;
}

export function outputPath(dir, rel) {
  dir = path.resolve(dir);
  const file = path.resolve(dir, rel);
  const local = path.relative(dir, file);
  if (!local || local === '..' || local.startsWith('..' + path.sep) || path.isAbsolute(local)) {
    throw new Error('Media output must stay inside its course: ' + rel);
  }
  for (let p = file; p !== dir; p = path.dirname(p)) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Linked media output: ' + rel);
  }
  return file;
}

function workspace(dir) {
  const real = fs.realpathSync(dir);
  const key = createHash('sha256').update(real).digest('hex').slice(0, 24);
  return path.resolve(real, '../../.runtime/builds', key);
}

function ownerAlive(lock) {
  const pid = Number(fs.readFileSync(lock, 'utf8'));
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Invalid build lock: ' + lock);
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
}

function acquire(base) {
  fs.mkdirSync(base, { recursive: true });
  const lock = path.join(base, 'lock');
  const ticket = path.join(base, randomUUID());
  fs.writeFileSync(ticket, String(process.pid));
  try {
    // 先写完所有者再原子争用，避免把尚未写入 PID 的活动任务误判为中断。
    if (fs.existsSync(lock) && !ownerAlive(lock)) {
      const reclaim = path.join(base, 'reclaim');
      fs.linkSync(ticket, reclaim);
      try { if (fs.existsSync(lock) && !ownerAlive(lock)) fs.unlinkSync(lock); }
      finally { fs.unlinkSync(reclaim); }
    }
    fs.linkSync(ticket, lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Course busy: another build or delivery is active');
    throw error;
  } finally {
    fs.unlinkSync(ticket);
  }
  return () => fs.unlinkSync(lock);
}

function recover(dir, base) {
  const journal = path.join(base, 'pending.json');
  if (!fs.existsSync(journal)) return;
  const { job, entries } = JSON.parse(fs.readFileSync(journal, 'utf8'));
  const work = outputPath(base, job);
  if (path.dirname(work) !== base || !/^job-[a-z0-9]+$/i.test(job)) throw new Error('Invalid recovery directory');
  // 备份只读，全部恢复后才能删除日志。回滚本身中断也可重试。
  for (const { rel, existed } of entries) {
    const target = outputPath(dir, rel);
    if (!existed) fs.rmSync(target, { force: true });
    else fs.copyFileSync(outputPath(work, path.join('old', rel)), target);
  }
  fs.unlinkSync(journal);
  fs.rmSync(work, { recursive: true, force: true });
}

// 一门课的不同显示语言可能共用时序、双轨或字幕，按真实课程目录互斥。
export function lockCourses(dirs) {
  const releases = [];
  const release = () => { for (const unlock of releases.reverse()) unlock(); };
  try {
    for (const dir of new Set(dirs.map(d => fs.realpathSync(d)))) {
      const base = workspace(dir);
      releases.push(acquire(base));
      recover(dir, base);
      // 持锁后没有活跃写者。若生成阶段被强制终止，遗留的候选目录不再有读者。
      for (const name of fs.readdirSync(base)) {
        if (/^job-[a-z0-9]{6}$/i.test(name)) fs.rmSync(outputPath(base, name), { recursive: true, force: true });
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

function commit(dir, base, work, stage, files) {
  const entries = files.map(rel => {
    const target = outputPath(dir, rel);
    const existed = fs.existsSync(target);
    if (existed) {
      const backup = path.join(work, 'old', rel);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(target, backup);
    }
    return { rel, existed };
  });
  const journal = path.join(base, 'pending.json');
  writeFileAtomic(journal, JSON.stringify({ job: path.basename(work), entries }));
  try {
    for (const { rel } of entries) {
      const candidate = path.join(stage, rel), target = path.join(dir, rel);
      if (!fs.existsSync(candidate)) fs.rmSync(target, { force: true });
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(candidate, target);
      }
    }
    fs.unlinkSync(journal);
  } catch (error) {
    try { recover(dir, base); }
    catch (rollback) { throw new AggregateError([error, rollback], 'Recovery required: ' + journal); }
    throw error;
  }
}

export function publishMedia(videoDir, names, generate) {
  const base = workspace(videoDir);
  const files = names.map(name => path.relative(videoDir, outputPath(videoDir, name)));
  const keys = process.platform === 'win32' ? files.map(f => f.toLowerCase()) : files;
  if (new Set(keys).size !== files.length) throw new Error('Overlapping media outputs');
  const work = fs.mkdtempSync(path.join(base, 'job-'));
  const stage = path.join(work, 'new');
  const map = path.join(work, 'files.json');
  try {
    fs.mkdirSync(stage);
    fs.writeFileSync(map, JSON.stringify({ videoDir, stage, files }));
    generate({ work, stage, map });
    commit(videoDir, base, work, stage, files);
  } finally {
    if (!fs.existsSync(path.join(base, 'pending.json'))) fs.rmSync(work, { recursive: true, force: true });
  }
}
