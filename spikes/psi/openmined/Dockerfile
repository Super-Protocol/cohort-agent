# OpenMined PSI 2.0.6 (WASM) inside a Node service.
# Base image pinned by digest: the image hash is part of Deployment Evidence.
FROM node:22-bookworm-slim@sha256:3f85f6ebae3420802287ac84c5d8f12390b5b594d1348c23940151ea59a2e3e6

WORKDIR /app
COPY package.json package-lock.json ./
# @openmined/psi.js 2.0.6 declares its protobuf codegen toolchain
# (protoc-gen-js, protoc-gen-ts, ts-protoc-gen, @grpc/grpc-js) as RUNTIME
# dependencies, dragging ~38 packages and the adm-zip CVEs into the image.
# The published Node bundle requires nothing but `crypto` and `fs`, so they are
# removed and the removal is proved by loading the library in the same layer.
RUN npm ci --omit=dev --ignore-scripts \
 && rm -rf node_modules/protoc-gen-js node_modules/protoc-gen-ts \
           node_modules/ts-protoc-gen node_modules/@grpc node_modules/adm-zip \
 && node -e "import('@openmined/psi.js').then(m=>m.default()).then(p=>{if(!p.server)process.exit(1);console.log('psi.js loads without the codegen toolchain')})" \
 && npm cache clean --force
COPY src/ ./src/
USER node
CMD ["node", "src/server.mjs"]
