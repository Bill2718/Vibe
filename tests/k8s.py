"""Run from repository root with Helm, Docker, Python + PyYAML and a built Vibe image."""
import base64, json, os, secrets, subprocess, time, urllib.request, yaml
from urllib.parse import unquote, urlsplit

def run(*args, data=None):
    return subprocess.check_output(args, text=True, input=data).strip()

chart = os.getenv('VIBE_CHART', 'deploy/helm/vibe')
image = os.getenv('VIBE_IMAGE', 'vibe:k8s-test')
name = 'vibe-test-' + secrets.token_hex(5)
host = 'vibe.example.com'
password = secrets.token_hex(10) + ' +/%@:#?&$'
config = dict(image=dict(repository='harbor.example.com/team/vibe', pullSecret='harbor'),
              ingress=dict(host=host, tlsSecret='tls', className='nginx'),
              storage=dict(nfs=dict(server='nfs.example.com', path='/vibe')),
              database=dict(url='postgresql://db:5432/vibe', username='app', password=password))

def render(values):
    resources = yaml.safe_load_all(run('helm','template','vibe',chart,'-f','-',data=json.dumps(values)))
    return {r['metadata']['name'] if r['kind'] == 'Secret' else r['kind']: r for r in resources if r}

run('helm','lint',chart,'-f','-',data=json.dumps(config))
docs = render(config)
assert set(docs) == {'Deployment','vibe-db','Service','Ingress'}
uri = base64.b64decode(docs['vibe-db']['data']['VIBE_DATABASE_URL']).decode()
assert unquote(urlsplit(uri).password) == password
assert render(dict(config, database=dict(url=uri)))['vibe-db'] == docs['vibe-db']
external = render(dict(config, database=dict(existingSecret='pg',caSecret='ca'), storage=dict(existingClaim='data')))
assert 'vibe-db' not in external
assert external['Deployment']['spec']['template']['spec']['volumes'][0]['persistentVolumeClaim']['claimName'] == 'data'
admin_ref = render(dict(config, admin=dict(existingSecret='bootstrap')))
env = admin_ref['Deployment']['spec']['template']['spec']['containers'][0]['env']
assert next(e for e in env if e['name']=='VIBE_ADMIN_PASSWORD')['valueFrom']['secretKeyRef'] == {
    'name':'bootstrap', 'key':'VIBE_ADMIN_PASSWORD'}
assert 'vibe-admin' not in admin_ref
for invalid in [dict(admin=dict(username='bad name')), dict(admin=dict(password='short')),
                dict(admin=dict(password=' '*10)), dict(admin=dict(password=12345678)),
                dict(admin=dict(existingSecret='bootstrap', password=secrets.token_hex(10))),
                dict(database=dict(url='postgresql://db/vibe')), dict(storage=dict(existingClaim='data',nfs=dict(path='/vibe'))), dict(database=dict(existingSecret='db',url=uri))]:
    assert subprocess.run(['helm','template','vibe',chart,'-f','-'],input=json.dumps(dict(config,**invalid)),text=True,capture_output=True).returncode != 0
print('Helm templates OK', flush=True)

def docker(*args):
    return run('docker', *args)

def sql(statement, database="vibe"):
    return docker('exec',name+'-pg','psql','-U','postgres','-d',database,'-Atc',statement)

def wait_for(fn):
    for _ in range(90):
        try:
            if fn(): return
        except OSError: pass
        time.sleep(1)
    raise RuntimeError('startup timed out')

docker('network','create',name)
try:
    os.environ['POSTGRES_PASSWORD'] = secrets.token_hex(20)
    docker('run','-d','--name',name+'-pg','--network',name,'--network-alias','db','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=vibe','postgres:18.6-bookworm')
    wait_for(lambda: subprocess.call(['docker','exec',name+'-pg','pg_isready','-h','127.0.0.1','-U','postgres'],stdout=subprocess.DEVNULL)==0)
    sql("CREATE ROLE app LOGIN PASSWORD '" + password + "'")
    for case, admin in enumerate([{}, dict(username='ops.lead'), dict(username='ops_01', password=secrets.token_hex(12)+' @#$%')]):
        database = 'vibe' + str(case)
        volume = name + '-' + database
        sql('CREATE DATABASE ' + database)
        sql('GRANT USAGE,CREATE ON SCHEMA public TO app', database)
        os.environ['VIBE_DATABASE_URL'] = uri.rsplit('/',1)[0] + '/' + database
        login = admin.get('username','admin')
        try:
            for iteration in range(2):
                settings = admin if iteration == 0 else dict(username='other', password=secrets.token_hex(16))
                manifests = render(dict(config, admin=settings))
                app = manifests['Deployment']['spec']['template']['spec']['containers'][0]
                probe = app['readinessProbe']['httpGet']
                args = []
                for item in app['env']:
                    key = item['name']
                    if key == 'VIBE_ADMIN_PASSWORD':
                        ref = item['valueFrom']['secretKeyRef']
                        assert ref['name'] == 'vibe-admin'
                        os.environ[key] = base64.b64decode(manifests[ref['name']]['data'][ref['key']]).decode()
                        assert os.environ[key] == settings['password'] and os.environ[key] not in str(app)
                    elif 'value' in item:
                        os.environ[key] = item['value']
                    args.extend(['-e',key])
                docker('run','-d','--name',name,'--network',name,'-p','127.0.0.1::4671',
                       '-v',volume+':/var/lib/vibe',*args,image)
                base = 'http://' + docker('port',name,'4671/tcp')
                def request(path,body=None,cookie=''):
                    headers = {'Host':probe['httpHeaders'][0]['value'],'Origin':'https://'+host,
                               'X-Vibe':'1','Content-Type':'application/json','Cookie':cookie}
                    with urllib.request.urlopen(urllib.request.Request(base+path,body,headers),timeout=3) as response:
                        assert json.load(response)['ok']
                        return response.headers.get('Set-Cookie','').split(';')[0] or True
                wait_for(lambda: request(probe['path']))
                if 'password' in admin:
                    docker('exec',name,'test','!','-e','/var/lib/vibe/access.txt')
                    initial = admin['password']
                else:
                    access = docker('exec',name,'cat','/var/lib/vibe/access.txt')
                    assert '账号 '+login+'\n' in access
                    initial = access.split()[-1]
                    assert len(initial)==20
                assert sql('SELECT username FROM users WHERE root',database)==login
                assert sql('SELECT count(*) FROM users',database)=='1'
                current = initial if iteration == 0 else changed
                cookie = request('/vibe/api/login',json.dumps(dict(username=login,password=current)).encode())
                if iteration == 0:
                    changed = secrets.token_hex(20)
                    request('/vibe/api/password',json.dumps(dict(current=current,next=changed)).encode(),cookie)
                state = sql('SELECT name,applied FROM schema_migrations ORDER BY name; SELECT id,hash FROM users',database)
                if iteration == 0:
                    previous = state
                else:
                    assert previous == state
                print(login,'startup',iteration+1,'OK, migrations:',sql('SELECT count(*) FROM schema_migrations',database),flush=True)
                docker('rm','-f',name)
        finally:
            subprocess.run(['docker','rm','-f',name],capture_output=True)
            subprocess.run(['docker','volume','rm',volume],capture_output=True)
finally:
    for args in [('rm','-fv',name+'-pg'),('network','rm',name)]:
        subprocess.run(['docker',*args],capture_output=True)
