import {prepare} from './release.mjs';
import {execFileSync} from 'node:child_process';

execFileSync(process.platform==='win32'?'python':'python3',['src/build.py'],{
  stdio:'inherit',env:{...process.env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'}
});
prepare();
