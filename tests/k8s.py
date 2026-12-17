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
    return {r['kind']: r for r in yaml.safe_load_all(run('helm','template','vibe',chart,'-f','-',data=json.dumps(values))) if r}

run('helm','lint',chart,'-f','-',data=json.dumps(config))
docs = render(config)
assert set(docs) == {'Deployment','Secret','Service','Ingress'}
uri = base64.b64decode(docs['Secret']['data']['VIBE_DATABASE_URL']).decode()
assert unquote(urlsplit(uri).password) == password
assert render(dict(config, database=dict(url=uri)))['Secret'] == docs['Secret']
external = render(dict(config, database=dict(existingSecret='pg',caSecret='ca'), storage=dict(existingClaim='data')))
assert 'Secret' not in external
assert external['Deployment']['spec']['template']['spec']['volumes'][0]['persistentVolumeClaim']['claimName'] == 'data'
for invalid in [dict(database=dict(url='postgresql://db/vibe')), dict(storage=dict(existingClaim='data',nfs=dict(path='/vibe'))), dict(database=dict(existingSecret='db',url=uri))]:
    assert subprocess.run(['helm','template','vibe',chart,'-f','-'],input=json.dumps(dict(config,**invalid)),text=True,capture_output=True).returncode != 0
print('Helm templates OK', flush=True)

def docker(*args):
    return run('docker', *args)

def sql(statement):
    return docker('exec',name+'-pg','psql','-U','postgres','-d','vibe','-Atc',statement)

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
    sql("GRANT USAGE,CREATE ON SCHEMA public TO app")
    os.environ['VIBE_DATABASE_URL'] = uri
    app = docs['Deployment']['spec']['template']['spec']['containers'][0]
    probe = app['readinessProbe']['httpGet']
    for iteration in range(2):
        docker('run','-d','--name',name,'--network',name,'-p','127.0.0.1::4671','-v',name+':/var/lib/vibe','-e','VIBE_DATABASE_URL',*['--env='+e['name']+'='+e['value'] for e in app['env'] if 'value' in e],image)
        base = 'http://' + docker('port',name,'4671/tcp')
        def request(path,body=None):
            headers = {'Host':probe['httpHeaders'][0]['value'],'Origin':'https://'+host,'X-Vibe':'1','Content-Type':'application/json'}
            with urllib.request.urlopen(urllib.request.Request(base+path,body,headers),timeout=3) as response:
                return json.load(response)['ok']
        wait_for(lambda: request(probe['path']))
        initial = docker('exec',name,'cat','/var/lib/vibe/access.txt').split()[-1]
        assert request('/vibe/api/login',json.dumps(dict(username='admin',password=initial)).encode())
        state = sql('SELECT name,applied FROM schema_migrations ORDER BY name; SELECT id,hash FROM users')
        if iteration == 0:
            previous = state
            assert sql('SELECT count(*) FROM users') == '1'
        else:
            assert previous == state
        print('Startup',iteration+1,'OK, migrations:',sql('SELECT count(*) FROM schema_migrations'),flush=True)
        docker('rm','-f',name)
finally:
    for args in [('rm','-fv',name,name+'-pg'),('volume','rm',name),('network','rm',name)]:
        subprocess.run(['docker',*args],capture_output=True)
