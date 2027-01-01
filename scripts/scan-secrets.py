"""Scan Git objects (including reflogs and stashes) and on-disk reports, without printing matches."""
import io
import re
import tempfile
import zipfile
import subprocess
from collections import Counter
from pathlib import Path

import pymupdf

pattern = re.compile(rb'(?<![A-Za-z0-9])sk-[A-Za-z0-9_][A-Za-z0-9_.-]*', re.I)
counts = Counter()
hits = []
privacy = Counter()
sensitive = {
    'private key or token': rb'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_|xox[baprs]-|AIza|AKIA|ASIA|hf_|glpat-)[a-zA-Z0-9_-]{16,}|eyJ[a-zA-Z0-9_-]{12,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+',
    'embedded credential': rb'(?:api[_-]?key|access[_-]?token|password|client_secret|_authToken)\s*[=:]\s*["\x27]?[A-Za-z0-9_./+-]{16,}|Bearer [a-z0-9_.-]{20,}|https?://[^\s/:]+:[^\s/@]+@',
}
identifiers = {
    'user path': rb'(?:/(?:Users|home)/[^/\s"<>]{2,}/|[A-Z]:[\\/]+Users[\\/]+[^\\/\s"]+|/(?:private/)?var/folders/|/root/\.)',
    'email': rb'[a-z0-9_.+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+',
    'local host': rb'[a-z0-9-]+\.(?:home\.local|lan)\b',
    'private address': rb'(?<![.0-9])(?:10\.[0-9]{1,3}|192\.168|172\.(?:1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3}(?![.0-9])',
    'provider identifier': rb'\b(?:org-|proj_|user-|resp_|req_)[A-Za-z0-9_-]{16,}',
    'contact number': rb'(?<![a-z0-9])(?:\+1[ .-])?\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}\b',
}
def inspect(data, label, group):
    for name, regex in sensitive.items():
        if re.search(regex,data,re.I):
            hits.append((label,name))
    for name, regex in identifiers.items():
        if re.search(regex,data,re.I):
            privacy[group+' / '+name] += 1



def scan(data, label, group='refs'):
    inspect(data,label,group)
    counts["items"] += 1
    for match in pattern.finditer(data):
        # Count short incidental prefixes in compressed bytes separately.
        if len(match[0]) < 11 and not match[0].lower().startswith(b'sk-' + b'proj-'):
            counts['short_fragments'] += 1
        else:
            hits.append(label)
    if data.startswith(b'PK\x03\x04'):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for entry in archive.infolist():
                counts['archive_members'] += 1
                scan(entry.filename.encode(), label + ' ZIP name',group+' ZIP')
                scan(archive.read(entry), label + ' ZIP member',group+' ZIP')
    if data.startswith(b'%PDF'):
        counts['pdf'] += 1
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            text = '\n'.join(p.get_text() for p in doc).encode()
            extra = str(doc.metadata).encode()+doc.get_xml_metadata().encode()
            for page in doc:
                extra += str(page.get_links()).encode()
            inspect(text+b' '+extra,label,group+' PDF text/metadata')
            if pattern.search(extra) or pattern.search(text) or pattern.search(re.sub(rb'\s+', b'', text)):
                hits.append(label + ' PDF text')
            for i in range(1, doc.xref_length()):
                if not doc.xref_is_stream(i):
                    continue
                stream = doc.xref_stream(i)
                inspect(stream,label,group+' PDF streams')
                if pattern.search(stream):
                    hits.append(label + ' PDF stream')


def objects(directory, prefix):
    git = subprocess.Popen(['git', '--no-replace-objects', 'cat-file', '--batch-all-objects', '--batch'], cwd=directory, stdout=subprocess.PIPE)
    with git.stdout as stream:
        while header := stream.readline():
            oid, kind, n = header.split()
            data = stream.read(int(n))
            if len(data) != int(n) or stream.read(1) != b'\n':
                raise RuntimeError('Incomplete Git object')
            counts[prefix + kind.decode()] += 1
            scan(data,oid.decode(),prefix+kind.decode())
    if git.wait():
        raise RuntimeError('Git scan failed')

objects('.', '')
for cmd in [['for-each-ref','--format=%(refname)'], ['reflog','show','--all','--format=%gs']]:
    scan(subprocess.check_output(['git', *cmd]),cmd[0])
for root in ['reports', 'docs']:
    for path in sorted(Path(root).rglob('*')):
        if path.is_file():
            counts[root] += 1
            scan(str(path).encode(), 'filename', root)
            scan(path.read_bytes(), 'file '+str(counts[root]), root)
            if path.suffix == '.bundle':
                with tempfile.TemporaryDirectory() as tmp:
                    subprocess.run(['git','init','--bare','-q',tmp],check=True)
                    subprocess.run(['git','bundle','unbundle',str(path.resolve())],cwd=tmp,
                                   stdout=subprocess.DEVNULL,check=True)
                    objects(tmp, 'bundle_')
for command in [['branch','-a','--list'],['stash','list','--format=%H'],['rev-list','--all','--reflog']]:
    counts[command[0]] = len(subprocess.check_output(['git', *command]).splitlines())
print('Privacy indicators by source, counts of matching items only:',dict(privacy))
print(dict(counts), 'matching items:', len(hits))
for label in hits:
    print(label)
raise SystemExit(bool(hits))
