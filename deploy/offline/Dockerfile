ARG NGINX_IMAGE=nginx:stable-alpine
FROM ${NGINX_IMAGE}
# The archive contains dist/ and an empty, writable var/lib/vibe/ for UID 1000.
ADD dist.tar.gz /
WORKDIR /dist
ENV VIBE_HOME=/var/lib/vibe VIBE_BIND=127.0.0.1 VIBE_PORT=4672
USER 1000:1000
EXPOSE 4671
STOPSIGNAL SIGTERM
ENTRYPOINT ["/dist/runtime/ld-linux-x86-64.so.2","--library-path","/dist/runtime","/dist/runtime/node","/dist/serve.mjs"]
