# Fixtures

`swarm-root-ca.pem` is the real `CN=Super Swarm Root CA` certificate as served in the
`certChain` of `https://release.swarm.superprotocol.dev/.well-known/swarm-evidence` on
2026-12-27. It is public data: every client of that cloud receives it on every connection.

It is here so `policy pin-root` is tested against a root that actually carries an Intel TDX
quote in extension `0.6.9.42.840.113741.1337.6` and a network-type extension, rather than
against a hand-made certificate that only resembles one. The quote-integrity and report-data
checks run offline, so the test needs no network; the collateral-backed TCB check does, and is
not part of the test.
