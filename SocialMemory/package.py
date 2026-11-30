#!/usr/bin/env python3
"""Build Social Memory: compile social.rs with the SDK's exact flags, inline the
companion (brain.js + app.js) and validate. Usage: python3 SocialMemory/package.py [out.html]"""
from pathlib import Path
import base64, subprocess, sys, tempfile
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / 'CompanionExample'))
from validate import validate_html

def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'dist' / 'SocialMemory.html')
    with tempfile.TemporaryDirectory(prefix='social-memory-') as d:
        module = Path(d) / 'social.wasm'
        subprocess.run(['rustc', str(HERE / 'social.rs'), '--edition=2021', '--target=wasm32-unknown-unknown', '--crate-type=cdylib',
            '-C', 'opt-level=z', '-C', 'panic=abort', '-C', 'lto=fat', '-C', 'codegen-units=1', '-C', 'link-arg=--no-entry',
            '-C', 'link-arg=--strip-all', '-C', 'target-feature=-bulk-memory,+bulk-memory-opt,-reference-types',
            '-C', 'link-arg=-zstack-size=8192', '-C', 'link-arg=--initial-memory=65536', '-C', 'link-arg=--max-memory=65536',
            '-A', 'dead_code', '-o', str(module)], check=True)
        wasm = module.read_bytes()
    scripts = [(HERE / 'companion' / name).read_text(encoding='utf-8') for name in ('brain.js', 'app.js')]
    html = (HERE / 'companion' / 'index.html').read_text(encoding='utf-8').replace('<!--SCRIPTS-->',
        '\n'.join('<script>' + s + '</script>' for s in scripts) + '\n<script type="application/mira-wasm">' + base64.b64encode(wasm).decode() + '</script>')
    title, size = validate_html(html)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')
    print(f'{out}: {len(html.encode())} bytes HTML, {size} bytes WASM, title {title!r}')

if __name__ == '__main__':
    main()
