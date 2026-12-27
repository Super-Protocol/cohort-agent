## Others considered and not measured

The brief allows adding candidates that are maintained and permissively
licensed. Four were checked and none of them earned a build:

| Project | License | State | Why not |
|---|---|---|---|
| [`secretflow/psi`](https://github.com/secretflow/psi) | Apache-2.0 | alive (pushed 2026-11-24, 57 stars) | The strongest technical alternative — ECDH-PSI, KKRT, RR22 and an unbalanced mode in one library. C++ with Python bindings only; from Node it costs exactly what APSI costs, a sidecar, and it drags the SecretFlow Bazel world into the image for protocols this application does not need. |
| [`Visa-Research/volepsi`](https://github.com/Visa-Research/volepsi) | MIT | **archived** 2025-09 | Archived upstream. Not a dependency for a public reference application. |
| [`osu-crypto/libPSI`](https://github.com/osu-crypto/libPSI) | **unclear** (GitHub reports no recognised license) | last push 2024-12 | Research code, no release, and the license question alone disqualifies it for something that is going public. |
| npm registry, searched for PSI packages | — | — | `@openmined/psi.js` is the only private-set-intersection library published to npm at all. Everything else called `psi` there is PageSpeed Insights or a design system. |
