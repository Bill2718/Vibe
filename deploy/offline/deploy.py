"""Offline Vibe launcher. Only Python's standard library is used."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent


def fail(message):
    raise SystemExit('部署中止：' + message)


def info(message):
    print(message, flush=True)


def read_env(path):
    values = {}
    for i, line in enumerate(path.read_text(encoding='utf-8-sig').splitlines(), 1):
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        key, sep, value = line.partition('=')
        key, value = key.strip(), value.strip()
        if not sep or not re.fullmatch('[A-Z][A-Z0-9_]*', key) or key in values:
            fail(f'{path.name} 第 {i} 行格式错误或键重复')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        values[key] = value
    return values


def run(*args, data=None, private=False, env=None):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, text=True,
                            stderr=subprocess.PIPE if private else None, env=env)
    if result.returncode:
        # Never print user input, rendered Secrets or the process environment.
        fail(' '.join(args[:2]) + ' 失败，请检查当前步骤的配置、网络与权限')
    return result.stdout.strip()


def verify():
    manifest = ROOT / 'SHA256SUMS'
    charts = list(ROOT.glob('vibe-*.tgz'))
    if len(charts) != 1 or not manifest.is_file():
        fail('请在完整解压的 Dist 包中执行，目录内只能有一个 Chart')
    required = {'Dockerfile', '.dockerignore', 'dist.tar.gz', 'IMAGE_TAG', charts[0].name}
    for line in manifest.read_text().splitlines():
        digest, name = line.split(None, 1)
        if name not in required:
            continue
        h = hashlib.sha256()
        with (ROOT / name).open('rb') as f:
            for block in iter(lambda: f.read(1024 * 1024), b''):
                h.update(block)
        if h.hexdigest() != digest:
            fail(name + ' 校验失败，请重新下载原包')
        required.remove(name)
    if required:
        fail('包内校验清单缺少 ' + ', '.join(sorted(required)))
    return str(charts[0])


def load_config():
    path = ROOT / 'vibe.env'
    template = ROOT / 'vibe.env.example'
    if not path.exists():
        shutil.copyfile(template, path)
        fail('已创建 vibe.env，请先填写配置再运行')
    path.chmod(0o600)
    cfg = read_env(template)
    supplied = read_env(path)
    unknown = supplied.keys() - cfg.keys()
    if unknown:
        fail('未知配置项 ' + ', '.join(sorted(unknown)))
    # Never silently restore an example endpoint missing from a user's file.
    for key, val in cfg.items():
        if 'example.com' in val:
            cfg[key] = ''
    cfg.update(supplied)
    for key in ('KUBECONFIG', 'TLS_CERT_FILE', 'TLS_KEY_FILE', 'HEALTH_CA_FILE'):
        if cfg[key]:
            cfg[key] = os.path.expanduser(cfg[key])
            if not Path(cfg[key]).is_file():
                fail(key + ' 指向的文件不存在')
    return cfg


def validate(c):
    def need(*keys):
        for key in keys:
            if not c[key] or ('example.com' in c[key] and key in
                              ('VIBE_HOST','HARBOR','NGINX_IMAGE','NFS_SERVER','DB_URL')):
                fail('请在 vibe.env 填写实际的 ' + key)
    need('VIBE_HOST','HARBOR','HARBOR_PROJECT','IMAGE_NAME','NAMESPACE','RELEASE','TLS_SECRET')
    if c['IMAGE_MODE'] not in ('auto', 'reuse', 'build'):
        fail('IMAGE_MODE 应为 auto、reuse 或 build')
    if c['IMAGE_MODE'] != 'reuse':
        need('NGINX_IMAGE','HARBOR_USERNAME','HARBOR_PASSWORD')
    if not c['PULL_SECRET']:
        if c['PULL_USERNAME'] or c['PULL_PASSWORD']:
            need('PULL_USERNAME','PULL_PASSWORD')
        else:
            need('HARBOR_USERNAME','HARBOR_PASSWORD')
    if not c['NFS_PVC']:
        need('NFS_SERVER','NFS_PATH')
    if not c['DB_SECRET']:
        need('DB_URL','DB_USERNAME','DB_PASSWORD')
    if c['TLS_CERT_FILE'] or c['TLS_KEY_FILE']:
        need('TLS_CERT_FILE','TLS_KEY_FILE')
    if not re.fullmatch(r'[a-z0-9][a-z0-9.-]*(:[0-9]+)?', c['HARBOR']):
        fail('HARBOR 仅填主机和可选端口')
    for key in ('RELEASE','NAMESPACE','TLS_SECRET','PULL_SECRET','DB_SECRET','ADMIN_SECRET',
                'DB_CA_SECRET','NFS_PVC','VIBE_HOST','INGRESS_CLASS','HARBOR_PROJECT','IMAGE_NAME'):
        if c[key] and not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', c[key]):
            fail(key + ' 名称格式错误')
    if len(c['RELEASE']) > 53 or '.' in c['RELEASE'] or '.' in c['NAMESPACE']:
        fail('请检查 RELEASE 和 NAMESPACE')
    if not re.fullmatch(r'[1-9][0-9]*[smh]', c['TIMEOUT']):
        fail('TIMEOUT 示例为 10m')
    if c['NGINX_IMAGE'].startswith('-') or re.search(r'\s', c['NGINX_IMAGE']):
        fail('请检查 NGINX_IMAGE')
    if not re.fullmatch(r'[A-Za-z0-9_.-]{2,40}', c['ADMIN_USERNAME']):
        fail('ADMIN_USERNAME 只允许 2–40 位字母、数字、点、下划线或连字符')
    if c['ADMIN_PASSWORD'] and (not 8 <= len(c['ADMIN_PASSWORD']) <= 128 or not c['ADMIN_PASSWORD'].strip()):
        fail('ADMIN_PASSWORD 需为 8–128 位非全空白密码，留空则自动生成')
    if c['ADMIN_PASSWORD'] and c['ADMIN_SECRET']:
        fail('ADMIN_PASSWORD 和 ADMIN_SECRET 只能填写一项')


def make_values(c, tag):
    annotations = {}
    if c['INGRESS_ANNOTATIONS']:
        annotations = json.loads(c['INGRESS_ANNOTATIONS'])
        if not isinstance(annotations, dict) or not all(isinstance(v, str) for v in annotations.values()):
            fail('INGRESS_ANNOTATIONS 应为字符串键值组成的 JSON 对象')
    elif c['INGRESS_CLASS'] == 'nginx':
        annotations['nginx.ingress.kubernetes.io/proxy-body-size'] = '110m'
    db = {'caSecret': c['DB_CA_SECRET']}
    if c['DB_SECRET']:
        db.update(existingSecret=c['DB_SECRET'])
    else:
        db.update(url=c['DB_URL'], username=c['DB_USERNAME'], password=c['DB_PASSWORD'])
    storage = ({'existingClaim': c['NFS_PVC']} if c['NFS_PVC'] else
               {'nfs': {'server': c['NFS_SERVER'], 'path': c['NFS_PATH']}})
    return dict(
        image=dict(repository='/'.join([c['HARBOR'],c['HARBOR_PROJECT'],c['IMAGE_NAME']]),
                   tag=tag, pullSecret=c['PULL_SECRET'] or c['RELEASE']+'-harbor'),
        ingress=dict(host=c['VIBE_HOST'], className=c['INGRESS_CLASS'],
                     tlsSecret=c['TLS_SECRET'], annotations=annotations),
        database=db, storage=storage,
        admin=dict(username=c['ADMIN_USERNAME'],password=c['ADMIN_PASSWORD'],existingSecret=c['ADMIN_SECRET']),
        resources=dict(requests=dict(cpu=c['CPU_REQUEST'],memory=c['MEMORY_REQUEST']),
                       limits=dict(cpu=c['CPU_LIMIT'],memory=c['MEMORY_LIMIT'])))


def publish(c, image):
    with tempfile.TemporaryDirectory() as tmp:
        # Keep Docker contexts and CLI plugins discoverable without copying registry credentials.
        original = Path(os.environ.get('DOCKER_CONFIG') or Path.home() / '.docker').resolve()
        for folder in ('cli-plugins', 'contexts'):
            if (original / folder).is_dir():
                (Path(tmp) / folder).symlink_to(original / folder, target_is_directory=True)
        if (original / 'config.json').is_file():
            config = json.loads((original / 'config.json').read_text())
            keep = {k: config[k] for k in ('currentContext','cliPluginsExtraDirs') if k in config}
            (Path(tmp) / 'config.json').write_text(json.dumps(keep))
        env = dict(os.environ, DOCKER_CONFIG=tmp)
        run('docker','login',c['HARBOR'],'--username',c['HARBOR_USERNAME'],'--password-stdin',
            data=c['HARBOR_PASSWORD']+'\n',env=env,private=True)
        base = c['NGINX_IMAGE']
        if subprocess.run(['docker','image','inspect','--platform','linux/amd64',base],
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=env).returncode:
            if not base.startswith(c['HARBOR']+'/'):
                fail('本地没有 AMD64 基础镜像，请先导入或指定同一 Harbor 内的 NGINX_IMAGE')
            run('docker','pull','--platform','linux/amd64',base,env=env)
        # A dedicated context keeps credentials out even if .dockerignore is changed.
        context = Path(tmp) / 'context'
        context.mkdir()
        for filename in ('Dockerfile','.dockerignore','dist.tar.gz'):
            shutil.copyfile(ROOT / filename, context / filename)
        run('docker','build','--platform','linux/amd64','--network=none','--pull=false',
            '--build-arg','NGINX_IMAGE='+base,'-t',image,str(context),env=env)
        info('推送镜像到 Harbor：' + image)
        run('docker','push',image,env=env)


def deploy(c, chart, values, check):
    namespace, release = c['NAMESPACE'], c['RELEASE']
    image = values['image']['repository'] + ':' + values['image']['tag']
    payload = json.dumps(values, ensure_ascii=False)
    run('helm','lint',chart,'-f','-',data=payload,private=True)
    run('helm','template',release,chart,'-n',namespace,'-f','-',data=payload,private=True)
    info('配置校验通过：' + image)
    if check:
        info('仅完成离线检查，未连接集群、推送镜像或修改资源。')
        return
    if c['KUBECONFIG']:
        os.environ['KUBECONFIG'] = c['KUBECONFIG']
    context = c['KUBE_CONTEXT'] or run('kubectl','config','current-context')
    if not context:
        fail('请在 vibe.env 指定目标集群 KUBECONFIG 和 KUBE_CONTEXT')
    info(f'[2/6] 目标集群 {context}，命名空间 {namespace}，应用 {release}')
    k = ['kubectl','--context',context]
    def kubectl(*args, **kwargs):
        return run(*k,'-n',namespace,*args,**kwargs)
    ns = run(*k,'get','namespace',namespace,'--ignore-not-found','-o','name')
    if not ns:
        meta = {'name':namespace}
        if c['RANCHER_PROJECT_ID']:
            meta['annotations'] = {'field.cattle.io/projectId':c['RANCHER_PROJECT_ID']}
        run(*k,'create','-f','-',data=json.dumps(dict(apiVersion='v1',kind='Namespace',metadata=meta)))
    for key in ('PULL_SECRET','DB_SECRET','ADMIN_SECRET','DB_CA_SECRET','TLS_SECRET'):
        if c[key] and not (key == 'TLS_SECRET' and c['TLS_CERT_FILE']):
            info('检查已有 Secret：'+c[key])
            kubectl('get','secret',c[key],'-o','name')
    if c['NFS_PVC']:
        kubectl('get','pvc',c['NFS_PVC'],'-o','name')
    if c['INGRESS_CLASS']:
        run(*k,'get','ingressclass',c['INGRESS_CLASS'],'-o','name')

    def managed_secret(name, kind, encoded):
        old = json.loads(kubectl('get','secret',name,'--ignore-not-found','-o','json') or '{}')
        owner = 'vibe-'+release
        meta = {'name':name, 'labels':{'app.kubernetes.io/managed-by':owner}}
        if old:
            if old['metadata'].get('labels',{}).get('app.kubernetes.io/managed-by') != owner or old['type'] != kind:
                fail('拒绝覆盖已有 Secret '+name+'，请在 vibe.env 引用已有凭据或更换名称')
            if old.get('data') == encoded:
                return
            meta['resourceVersion'] = old['metadata']['resourceVersion']
        obj = dict(apiVersion='v1',kind='Secret',metadata=meta,type=kind,data=encoded)
        kubectl('replace' if old else 'create','-f','-',data=json.dumps(obj),private=True)

    info('[3/6] 准备拉取凭据和 HTTPS 证书')
    if not c['PULL_SECRET']:
        def b64(s):
            return base64.b64encode(s.encode()).decode()
        user = c['PULL_USERNAME'] or c['HARBOR_USERNAME']
        password = c['PULL_PASSWORD'] or c['HARBOR_PASSWORD']
        auth = json.dumps({'auths':{c['HARBOR']:{'auth':b64(user+':'+password)}}})
        managed_secret(values['image']['pullSecret'],'kubernetes.io/dockerconfigjson',
                       {'.dockerconfigjson':b64(auth)})
    if c['TLS_CERT_FILE']:
        tls = kubectl('create','secret','tls',c['TLS_SECRET'],'--cert',c['TLS_CERT_FILE'],
                      '--key',c['TLS_KEY_FILE'],'--dry-run=client','-o','json',private=True)
        managed_secret(c['TLS_SECRET'],'kubernetes.io/tls',json.loads(tls)['data'])
    current = kubectl('get','deployment',release,'--ignore-not-found','-o',
                      'jsonpath={.spec.template.spec.containers[?(@.name=="vibe")].image}')
    info('[4/6] 准备应用镜像')
    if c['IMAGE_MODE']=='reuse' or (c['IMAGE_MODE']=='auto' and current == image):
        info('复用镜像：'+image)
    else:
        publish(c, image)
    info('[5/6] 安装或更新 Vibe，等待 Pod 就绪')
    run('helm','upgrade','--install',release,chart,'--kube-context',context,'-n',namespace,
        '-f','-','--wait','--timeout',c['TIMEOUT'],data=payload)
    url = 'https://'+c['VIBE_HOST']+'/vibe/'
    info('[6/6] 验证 '+url+'api/health')
    ca = ['--cacert',c['HEALTH_CA_FILE']] if c['HEALTH_CA_FILE'] else []
    for attempt in range(12):
        if attempt:
            time.sleep(5)
        result = subprocess.run(['curl','-q','-fsS','--max-time','6',*ca,url+'api/health'],
                                text=True,capture_output=True)
        try:
            if result.returncode == 0 and json.loads(result.stdout).get('ok') is True:
                break
        except (ValueError, AttributeError):
            pass
    else:
        fail('Helm 已完成，但 HTTPS 健康检查未通过。请核对 DNS、证书和 Ingress。')
    info('部署成功：'+url)
    if not current and not c['ADMIN_PASSWORD'] and not c['ADMIN_SECRET']:
        info('若本次为空库首次初始化，在目标集群的 Rancher 容器 Shell 中执行 cat /var/lib/vibe/access.txt 查看随机密码。')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check',action='store_true',help='只校验离线包和配置')
    args = parser.parse_args()
    os.chdir(ROOT)
    try:
        info('[1/6] 检查离线包和 vibe.env')
        c = load_config()
        validate(c)
        chart = verify()
        tag = c['IMAGE_TAG'] or (ROOT/'IMAGE_TAG').read_text().strip()
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}',tag):
            fail('IMAGE_TAG 标签格式错误')
        for cmd in (['helm'] if args.check else ['helm','kubectl','curl']+([] if c['IMAGE_MODE']=='reuse' else ['docker'])):
            if not shutil.which(cmd):
                fail('部署机缺少命令 '+cmd)
        deploy(c,chart,make_values(c,tag),args.check)
    except (OSError,ValueError) as exc:
        fail('请检查配置格式和文件路径：'+type(exc).__name__)
