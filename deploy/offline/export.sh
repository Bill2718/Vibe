#!/bin/sh
# Runs inside the online build image, without network access.
set -eu
mkdir -p /dist/runtime /dist/licenses
cp -R /app/server /app/skills /app/web /app/package.json /app/package-lock.json /app/node_modules /dist/
cp /usr/local/bin/node /dist/runtime/
cp -L /lib64/ld-linux-x86-64.so.2 /dist/runtime/
for lib in libdl.so.2 libstdc++.so.6 libm.so.6 libgcc_s.so.1 libpthread.so.0 libc.so.6; do
  cp -L "/lib/x86_64-linux-gnu/$lib" /dist/runtime/
done
cp /usr/local/LICENSE /dist/licenses/node
for pkg in libc6 libstdc++6 libgcc-s1; do
  cp "/usr/share/doc/$pkg/copyright" "/dist/licenses/$pkg"
done
cp /pack/serve.mjs /pack/nginx.conf /dist/
tar -C / -czf - dist var/lib/vibe
