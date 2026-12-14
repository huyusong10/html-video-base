import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { lockCourses, publishMedia } from '../../tools/lib/build-files.mjs';
import { createWindowMeter } from '../../tools/lib/audio-windows.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';

function setup(root) {
  const dir = path.join(root,'videos/demo');
  fs.mkdirSync(dir,{ recursive:true });
  fs.writeFileSync(path.join(dir,'old'),'first');
  fs.writeFileSync(path.join(dir,'removed'),'second');
  return dir;
}

function assertRestored(dir) {
  assert.equal(fs.readFileSync(path.join(dir,'old'),'utf8'),'first');
  assert.equal(fs.readFileSync(path.join(dir,'removed'),'utf8'),'second');
  assert.equal(fs.existsSync(path.join(dir,'added')),false);
}

test('publication isolates shared targets, rolls back replacements, additions and removals', () => withTempDir('rollback-',root => {
  const dir = setup(root);
  const unlock = lockCourses([dir]);
  const rename = fs.renameSync;
  try {
    assert.throws(() => lockCourses([dir]), /busy/);
    assert.throws(() => publishMedia(dir,['../outside'],()=>{}), /inside/);
    assert.throws(() => publishMedia(dir,['old','./old'],()=>{}), /Overlapping/);
    fs.renameSync = (from,to) => {
      if (to === path.join(dir,'last')) throw new Error('disk failure');
      return rename(from,to);
    };
    assert.throws(() => publishMedia(dir,['old','removed','added','last'],({stage}) => {
      for (const key of ['old','added','last']) fs.writeFileSync(path.join(stage,key),'new');
    }),/disk failure/);
    assertRestored(dir);
    publishMedia(dir,['old','removed','added'],({stage}) => {
      for (const key of ['old','added']) fs.writeFileSync(path.join(stage,key),'new');
    });
    assert.equal(fs.existsSync(path.join(dir,'removed')),false);
    assert.equal(fs.readFileSync(path.join(dir,'added'),'utf8'),'new');
  } finally { fs.renameSync = rename; unlock(); }
}));

test('a terminated writer is recovered before the next controlled read', () => withTempDir('crash-', root => {
  const dir = setup(root);
  const entry = new URL('../../tools/lib/build-files.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath,['--input-type=module','-e',`
    import {lockCourses, publishMedia} from '${entry}';
    import fs from 'node:fs';
    import path from 'node:path';
    const dir = process.argv[1], rename = fs.renameSync;
    lockCourses([dir]);
    fs.renameSync = (from,to) => {
      rename(from,to);
      if (to === path.join(dir,'added')) process.exit(42);
    };
    publishMedia(dir,['old','removed','added'],({stage}) => {
      for (const key of ['old','added']) fs.writeFileSync(path.join(stage,key),'new');
    });`,dir],{ encoding:'utf8' });
  assert.equal(result.status,42,result.stderr);
  assert.equal(fs.existsSync(path.join(dir,'removed')),false);
  const release = lockCourses([dir]);
  try { assertRestored(dir); } finally { release(); }
}));

test('streaming PCM statistics match full buffers across split samples and overlapping windows', () => {
  const values = [0,0.5,-0.25,1,0.5,-1,0,0];
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((v,i) => bytes.writeFloatLE(v,4*i));
  const ranges = [[2,9],[0,4],[1,5],[6,7],[9,11]];
  const expected = ranges.map(([a,b]) => {
    const samples = values.slice(a,b);
    return Math.sqrt(samples.reduce((sum,n) => sum + n*n,0) / (samples.length || 1));
  });
  for (let size=1; size<=bytes.length; size++) {
    const meter = createWindowMeter(1,ranges);
    for (let i=0;i<bytes.length;i+=size) meter.push(bytes.subarray(i,i+size));
    assert.deepEqual(meter.finish(),{duration:values.length,rms:expected});
  }
});
