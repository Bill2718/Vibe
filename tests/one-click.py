"""Test a released ZIP with real Helm rendering and stubbed remote services."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

STUB = r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
if tool == 'helm' and args[0] in ('lint','template'):
    os.execv(os.environ['TEST_HELM'], ['helm',*args])
if tool == 'docker' and args[0] in ('build','image') and os.environ.get('REAL_BUILD'):
    os.execv(os.environ['TEST_DOCKER'], ['docker',*args])
assert not any('Fake-Pass' in arg for arg in args)
with open('events','a') as log:
    print(tool, args[0], file=log)
if tool=='kubectl':
    if 'current-context' in args: print('lab')
    if 'deployment' in args and Path('installed').exists(): print(Path('installed').read_text())
    if 'namespace' in args and Path('installed').exists(): print('namespace/vibe')
    if 'create' in args:
        obj=json.load(sys.stdin)
        assert obj['kind'] in ('Namespace','Secret')
        if obj['kind']=='Secret':
            assert obj['type']=='kubernetes.io/dockerconfigjson'
            obj['metadata']['resourceVersion']='1'
            Path('registry').write_text(json.dumps(obj))
    if 'secret' in args and 'vibe-harbor' in args and Path('registry').exists():
        print(Path('registry').read_text())
elif tool=='helm':
    assert args[0]=='upgrade' and '--wait' in args
    v=json.load(sys.stdin)
    assert v['admin']['password']==v['database']['password']==os.environ['TEST_VALUE']
    assert v['ingress']['host']=='vibe.test'
    assert v['storage']['nfs']=={'server':'10.0.0.20','path':'/exports/vibe'}
    Path('installed').write_text(v['image']['repository']+':'+v['image']['tag'])
elif tool=='docker':
    if args[0]=='login':
        assert sys.stdin.read().rstrip()==os.environ['TEST_VALUE']
    if args[0]=='build':
        assert '--network=none' in args
        assert set(os.listdir(args[-1]))=={'Dockerfile','.dockerignore','dist.tar.gz'}
elif tool=='curl':
    assert args[-1]=='https://vibe.test/vibe/api/health'
    print('{"ok":true}')
'''

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    with zipfile.ZipFile(sys.argv[1]) as archive:
        assert archive.read('vibe.env') == archive.read('vibe.env.example')
        assert archive.getinfo('deploy.sh').external_attr >> 16 & 0o100
        archive.extractall(root)
    (root/'deploy.sh').chmod(0o755)
    for tool in ['docker','kubectl','helm','curl']:
        (root/tool).write_text(STUB)
        (root/tool).chmod(0o755)
    value='Fake-Pass#= $HOME $(touch unexpected)'
    env=dict(os.environ,TEST_VALUE=value,TEST_HELM=shutil.which('helm'),
             TEST_DOCKER=shutil.which('docker') or '',PATH=tmp+':'+os.environ['PATH'])
    def execute(*args, ok=True):
        res=subprocess.run(['./deploy.sh',*args],cwd=root,env=env,capture_output=True,text=True)
        assert 'Fake-Pass' not in res.stdout+res.stderr
        assert (res.returncode==0)==ok, res.stdout+res.stderr
        assert not (root/'unexpected').exists()
        print(res.stdout.strip().splitlines()[-1])
    execute(ok=False)
    settings={'HARBOR':'harbor.test','NGINX_IMAGE':'nginx:stable-alpine','HARBOR_USERNAME':'robot$test',
              'HARBOR_PASSWORD':value,'DB_USERNAME':'vibe_app','DB_PASSWORD':value,
              'DB_URL':'postgresql://db.test:5432/vibe','NFS_SERVER':'10.0.0.20','VIBE_HOST':'vibe.test',
              'ADMIN_PASSWORD':value}
    path=root/'vibe.env'
    path.write_text(''.join(k+'='+v+'\n' for k,v in settings.items()))
    execute('--check')
    assert not (root/'events').exists()
    execute()
    execute()
    events=(root/'events').read_text()
    assert events.count('docker push')==1 and events.count('helm upgrade')==2 and events.count('curl -q')==2
    path.write_text(path.read_text()+'VIBE_HOST=wrong.test\n')
    execute(ok=False)
    assert (root/'events').read_text()==events
    print('PASS: offline config, literal secrets, initial install and repeat deployment')
