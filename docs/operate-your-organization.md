# Operate your organization

Run your organization's Cohort Agent node from its console: sign in, change the
boundary, bind a dataset, move the agent settings, rotate the signing key.

You already have a deployment and the board hostname it serves. What this page
covers is the part that changes things — every step here ends in the node
signing a new generation and writing a receipt.

This page describes `main` at `7e5dd0a`. The newest marketplace listing version
measured and declared in [`listing/`](../listing/README.md) is `0.1.8`; the
operator console is what its successor carries, so check there which version your
own deployment runs.

Why the node signs rather than you, and what a receipt of your change proves, is
[Identity and authorization](identity-and-authorization.md). This page is the
procedure.

## Before you start

Your deployment applies changes only if its organization pack names an identity
provider under `trust.identityProvider`. Without one the console reads the
boundary and records proposals, as it did before, and everything below says so
on screen: *This deployment has no sign-in*. Adding a provider is a re-signed
pack — [Deploy your own organization](deploy-your-organization.md).

## 1. Sign in

Open the board hostname. Everything on it is behind the sign-in, `viewer`
included; the sign-in page itself, `/auth/*` and `/api/healthz` are not.

1. The page reads *Sign in to {organization}* and offers **Sign in with
   {provider}**, with your organization's name and your provider's `displayName`
   substituted — both out of the signed pack.
2. Your browser goes to the provider, you authenticate there, and it sends you
   back. Your password never reaches the node.
3. You land on the screen you asked for.

The session lives in the dashboard container, referenced by an `HttpOnly`,
`SameSite=Lax` cookie named `cohort_console_session`. No token reaches browser
JavaScript. The dashboard has one replica and keeps sessions in memory, so a Pod
restart signs everybody out.

### What needs no sign-in, and where it is

Nothing on the board — the proofs are the **node's**, on the node's own hostname,
and a sceptic needs no account for any of them:

| Document | Where |
| --- | --- |
| The sessions this node publishes, newest first | `https://<node>/.well-known/cohort-agent/receipts` |
| Each session's receipt bundle, which `verify` replays | `https://<node>/.well-known/cohort-agent/receipts/<session-id>/` |
| The organization ledger — every change its officer applied | `https://<node>/.well-known/cohort-agent/ledger` |
| The identity document a peer reads before it trusts anything here | `https://<node>/.well-known/cohort-agent/identity.json` |
| The platform's Deployment Evidence for the board | `https://<board>/.well-known/swarm-evidence` |

The sign-in page says so and its one button goes to the first of them. It used to
offer `/receipts` on the board instead, which is a page of this console and
therefore a redirect back to the sign-in — the gate is right and the button was
wrong (SUP-1418).

### When it refuses

Four refusals, four screens, because four different people can fix them.

| Screen | What happened | Who fixes it |
| --- | --- | --- |
| *Your account has no role here* | The token verified and carries none of the three role names | An administrator of your identity provider grants `officer`, `operator` or `viewer` |
| *{provider} did not answer* | The node could not reach the provider's discovery or key set | Whoever runs the provider |
| *The node rejected that token* | Issuer, audience, signature or expiry did not pass the node's checks | Signing in again gets a fresh token; twice in a row means the pack and the provider disagree |
| *This deployment has no sign-in* | The pack names no identity provider | Your privacy officer, with a re-signed pack |

## 2. Know which role you are

Your role comes from the token and from nowhere else. The console draws controls
your role can reach and the node refuses the rest again anyway.

| Role | May |
| --- | --- |
| **Viewer** | Read every screen behind the sign-in. Changes nothing. |
| **Operator** | Everything a viewer may; bind the data source, change sampling, start and stop sessions, export receipts. |
| **Officer** | Everything an operator may; apply a boundary, approve and revoke peers, change the model endpoint, change the organization and its identity provider, rotate the signing key, export and import the state archive. See *What is not in the console yet* for the two of those the console does not draw. |

Where a control is out of reach the console prints the sentence instead of a
disabled button — *Applying a boundary is an officer's. You are signed in as
operator.*

**An officer's write needs a recent authentication.** The node requires
`auth_time` inside ten minutes on every officer change
(`OFFICER_AUTH_MAX_AGE_MS`, `apps/node/src/auth/token-validator.ts`). A silent
refresh does not move it, so the console sends you back to the provider with
`prompt=login` when it is stale. Expect to type your password again before you
apply something, even though you are already signed in.

## 3. Change the boundary and apply it

**Boundary** in the nav. Officer only.

1. **Read what is running.** The sentence at the top is the policy set in force,
   with *Applied*, *Generation N* and *Applied by {who} · signed by the node*
   beside it. Generation 0 reads *Signed out of band with the organization's own
   key and mounted with the pack*.
2. **Change the sentence.** *Change the sentence* opens the draft. Each slot is
   a value read out of the signed set — the kind of answer, the attribute
   classes, the smallest group, raw records, free text. The heading says
   *Draft — not signed, not recorded*, and it means it.
3. **Watch the preview.** The node recompiles on every edit: the Cedar both
   engines will evaluate, the meaning hash the set would have, what moved, and
   how many agreements applying it would close. All of it is the node's answer,
   not the screen's arithmetic.
4. **Rewrite the readings that went stale.** `@summary` is your own reading of a
   rule and travels inside the hashed Cedar AST. The node will not rewrite one
   and refuses an apply that leaves one out, so the fields appear for every rule
   whose reading names a value you moved.
5. **Review.** *Review the change* shows the compiled set, both meaning hashes,
   what the apply closes, and what the receipt will carry.
6. **Say why.** *Why this change* is required. The words stay in this
   deployment's own sealed records; the published receipt carries
   `change.reason_hash` and not the words.
7. **Apply.** The button is *Apply*, and the line under it is *Your node signs
   and records it*. The node compiles, validates against the schema, computes the
   hash, refuses if the set has moved under you, signs with the organization
   signing key inside the enclave, writes the generation, emits the receipt and
   swaps the engine — in that order. A failure before the swap leaves the
   previous set in force.
8. **Read the answer.** *Applied and signed*, the new generation, and *This
   change is receipt `<span id>`*.

A rule the sentence has no slot for: *Edit the Cedar directly* takes the policy
text through the same compile, the same schema check, the same hash and the same
apply. A set whose rules are outside the shapes the sentence reads is shown in
full and never silently reshaped — the screen says *This set is not one the
sentence can describe*, and the way to change it is the way it was written.

### What it refuses, and what each refusal means

| On screen | Cause | What to do |
| --- | --- | --- |
| *The compiled set did not pass the schema check* | cedar-wasm refused the compiled set | The validator's own message names the part of the sentence; fix it in the draft |
| *Somebody else applied a change while this draft was open* | `baseGeneration` is no longer the generation in force — a 409 naming the generation to re-read against. The generation and not the meaning hash, because an apply that narrows only the attribute catalogue leaves that hash exactly where it was | Reload the applied sentence and make the change again on top of it |
| *Your sign-in expired between the review and the apply* | `auth_time` older than ten minutes — a 403 | Sign in again and apply the same draft |
| *The node could not finish writing the new generation* | A failure before the engine swap | Nothing changed. The previous set is still running and no receipt was written |

### What a change does to peers and to work in flight

Nothing is pushed. Each peer compares your new meaning hash against its own set
at **its next handshake**, and no earlier. Applying closes every agreement whose
boundary pair — the meaning hash and the entity set's hash it was admitted
under — differs from the pair now in force, so an apply that narrows only the
attribute catalogue closes agreements whose meaning hash never moved; each
closure is a `session.closed` receipt with its reason, and the peer
re-handshakes under the new set. A run of your own in flight stops at the egress
gateway with `refusal: boundary.changed`.

### Roll back

**Change history** in the nav: one row per generation, read from the node's own
records — when, who, what moved, both meaning hashes, the receipt. *Apply this
sentence again* opens an earlier generation's slots as a draft.

A rollback is a new generation whose meaning equals an older one, with a new
signature and a new receipt. History is never rewound.

A receipt id in that table resolves in the published ledger **across restarts**:
the ledger's span store is on your state claim and every start appends to it, so
a change applied by a process that has since ended is still published as the
receipt it was written as. The signed record in the hash column is what `verify`
replays.

## 4. Run a session

**Sessions** in the nav. Operator.

The list is one row per session your node holds a receipt store for, newest
first: the session it falls back to, every session an operator started here, and
every session a peer opened by naming its id in a hello — your node files its own
half of those, so the row is what **it** saw and never what it was told.

*Start a session* opens the question. Four things are yours to choose and every
option offered is one your signed set admits, because the form is built from what
your node serves rather than from a list the console keeps:

| Field | Where the options come from |
| --- | --- |
| **Kind of answer** | the output kinds a `permit` policy of the boundary in force names |
| **Attribute classes** | what the signed entity set declares |
| **Who to ask** | the peers your officer-signed pack approves |
| **What to ask about** | your study brief's criteria, narrowed to the members the published vocabulary closes each domain with |

A class your boundary no longer declares, or a peer your pack no longer approves,
is shown on its row and cannot be chosen: being told *your boundary does not
declare this* is the point, and a row that quietly disappeared would leave you
looking for it.

**Smallest group is stated and not asked.** It is your study brief's floor — the
number the boundary tests before anything leaves — and the passport bound beside
it is what your pack grants a request of its own. Lowering either is a boundary
change your officer applies; a session does not move it.

*Start the session* mints `s-<ulid>`, signs the parameters into
`sessions/<id>.json`, writes `session.started` and runs the act. The answer comes
back before the act finishes, because a handshake per organization plus a model
call per note is minutes of work: what you get is the id, and everything after
that is the **Session Room**, which opens on the session your node reports as in
force. Every participant files its receipts under that id, which is what
`verify --from` merges a bundle by.

### Watch, stop, run again

The card for the session that is running is drawn from the list and not from
having just started it, so it is still there after a reload and it is there for
somebody who was not the person who pressed Start.

- **Stop** asks first and says what it closes, counted by the store the stop will
  empty: *this closes 2 agreements and stops 1 run half-way*. After it, nothing
  new is admitted or sent under that session — see *What a session stops being
  able to do* below.
- **The session your deployment falls back to cannot be stopped.** Everything not
  bound to an exchange keeps filing into it, so it has no end to write. Its row
  is served as not stoppable, the control is not drawn, and the reason is on the
  screen.
- **Run again** starts a new session with the same parameters and a new id. The
  old one keeps its own receipts. It is offered for the question this screen
  asked and no other: your node publishes a session's parameters as a hash rather
  than as a document, so a row it did not start here has nothing to ask again
  from.

### What it refuses

- **422** names the parameter and the field it is on — a class the entity set
  does not declare, an output kind no policy permits, a peer the pack does not
  approve, a criterion the vocabulary does not carry. Nothing is minted.
- **403** is two different facts and two different screens: a **viewer** may read
  this page and not start anything, and an authentication your node wants proved
  again is its own panel with the step-up on it.
- **Nothing started** is an answer and not a fault: a deployment with no study
  brief has no question to ask, and a node already running an act runs one at a
  time.

## 5. Bind a dataset

**Data sources** in the nav. Operator.

The records server is a container of your own Pod and its address is part of the
measured spec, so it is not a setting. What you bind is the **dataset**: the
screen lists everything this deployment could bind — what the records server
reports over MCP, your own identifier set where you hold one, and every dataset
the signed entity set declares — and *Bind this dataset* applies it as
`settings.section: data.source`.

One row and one row only the screen will not bind:

- *Not in the signed boundary* — the signed entity set declares no
  `Cohort::Dataset` of that name, so the engine would have nothing to evaluate a
  request against. Declaring it is a boundary change, which is an officer's.

That is the node's rule for the apply and the screen applies no other, so every
binding your deployment can be in is one you can get back to from this screen.

Two rows it does bind and labels, because what reads the dataset is worth saying:

- *Read for the intersection, not over MCP* — a pseudonymous identifier set,
  which the node reads inside the perimeter for a private set intersection. The
  records server serves notes and does not list it. This is what a laboratory is
  bound to, and the count beside it is the set's size.
- *Declared, not served* — the entity set declares it and neither reader of this
  deployment holds it: no notes to count, no identifier set loaded. It still
  binds, and the row says what follows — the engine has an entity to evaluate a
  request against and the agent has nothing to count, so sessions answer nothing
  until that changes.

Attribute classes and the synthetic flag come from the signed entity set, not
from this screen.

## 6. Move the agent settings

**Agent settings** in the nav. Two sections, two roles.

| Section | Fields | Role |
| --- | --- | --- |
| `model.endpoint` | hostname, cloud, cloud build, base path, model name | Officer |
| `model.sampling` | `temperature`, `topP`, `seed`, `maxOutputTokens` | Operator |

The endpoint is a trust decision — where the organization's notes go — so it is
an officer's and the node checks the host against the roots your officer pinned.
The four sampling numbers are archived into every session bundle, because the
determinism claim of [the local agent](local-agent.md) is about them.

Both carry a reason and both answer with a generation and a receipt. The
generation counter is one counter for the whole organization: a boundary apply,
a peers apply and a settings apply all move it, so a settings screen drawn before
somebody else's boundary change is refused with the generation in force.

## 7. Organization settings

**Settings** in the nav. Officer, except where noted.

- **Name** — what peers see in a handshake and receipts carry.
- **Officers of this organization** — read-only and informational. Roles are
  granted and revoked in your identity provider; authority comes from the role
  claim on a verified token and from nothing on this list. This console records
  who used a role; it does not decide who has one.
- **Identity provider** — issuer, client id, role claim, and whether the
  provider's own deployment evidence is pinned. Changing it is an officer change,
  recorded like every other, and the node re-points its own validator at the new
  issuer after the generation is written.
- **Organization signing key** — its key id, when it came into use, and the
  retired keys. *Rotate the key* generates a new one inside the enclave and signs
  the succession with both keys. Nothing already signed is re-signed and nothing
  stops verifying; everything from then on carries the new key id.
- **Approvals** — *One officer*. A second officer per apply is designed and not
  built in this release. The row is served saying so.
- **Scheduled export** — off, daily or weekly, optionally including the private
  store. It writes onto the state volume, so it is not durability on its own;
  see below.
- **Export and import** — the archive out and the archive back in. Both are an
  officer's, and the card is absent on a deployment that applies nothing.

### Export the archive

*Download the archive* gives you one JSON document: every generation this
organization has applied, with its signatures and the chain between them, the
public halves of the keys those signatures resolve against, the two published
provenance documents and the ledger bundle as it is served. No private key
material is in it — a retired key checks what it signed and signs nothing ever
again, so the public half is all an import needs.

*Download it with the private store* gives you the same archive and, with it, the
access tokens the receipts carry hashes of and the names behind the subject
hashes. That is a file of bearer credentials, so the node serves it only to an
officer who authenticated within the last ten minutes; the screen says so before
it sends you back to your provider. The archive above needs no such proof,
because reading it authorizes nothing.

Take one before a planned listing version move. See *What survives a restart*
below for why it is the only durability across one.

### Import an archive

Choose the file and press *Import this archive*. Your node holds every key in it
to its own thumbprint, checks every record's signature, walks both chains and
loads every generation's set through the loader a start uses — all before
anything is in force. Then the newest generation of each chain is applied as a new
generation here, with a `set.imported` receipt naming the deployment it came from,
and the archive's signing keys are adopted as **retired** keys of this node: the
screen lists them under the signing key, and everything they signed keeps
verifying.

What it is anchored on is the officer, not a key id: generation 0 of the archive
has to verify against the officer key of the pack **this** node runs with. So an
archive another officer signed is refused with `officer` as the field, and the
refusal says why — changing officers is a re-signed pack
([Deploy your own organization](deploy-your-organization.md)), which is a
different act from an import. The node's own sentence is what the screen shows,
whatever it refuses.

## 8. What survives a restart, and what does not

Every generation is written sealed to a `PersistentVolumeClaim` of its own and
verified back on the next start. A restart loads the newest generation and the
chain behind it, and the boundary that was in force is in force again.

| Event | The applied state |
| --- | --- |
| Pod restart, reschedule inside the confidential VM | Survives |
| `unpublish` → `reconfigure` → `publish` | Survives |
| A move to a new listing version | **Lost** — a new deployment is a new namespace and a new, empty claim |
| A boot of the confidential VM | **Lost** — the platform wipes and re-encrypts the state disk on every boot |

After either loss the node rebuilds generation 0 from the pack and says so. What
brings the applied history back is the officer's export of the state archive,
which is why the schedule above exists. Take one before a planned version move.

The volume is sealed with a key that exists only inside the perimeter
(`credentials.stateKey`). A host operator can destroy it, and a node that finds
a claim it cannot open refuses to start rather than falling back to the pack.
What sealing does not stop is somebody truncating the chain to an earlier
generation, which is detected from outside the volume —
[Identity and authorization](identity-and-authorization.md) says where.

Both controls are on the **Settings** screen — *Export and import*, described
under section 6 above. An officer takes the archive before a version move and
imports it on the deployment that comes back, and the boundary in force, the
peers and the history are what they were.

## What is not in the console yet

Said here rather than left to be discovered. One thing is left: the node applies
it and signs and records it, the console draws no control for it, and a nav item
with nowhere to go is deliberately not drawn
(`apps/dashboard/src/app/console/hrefs.ts`).

- **Peers.** `POST /internal/console/peers/inspect` and `…/peers/apply` inspect
  a host's evidence, approve a version and revoke one. Until there is a screen,
  approving a peer is a re-signed pack, as in
  [Deploy your own organization](deploy-your-organization.md).

It is on the node's loopback surface, which is reachable from inside the Pod and
from nowhere on the network. So this is a statement about where the work
stands, not a way around the console.

One thing the console does and only for one session: a row opens the **Session
Room** when it is the session your node reports as in force, which is the newest
one it has written a receipt in. `GET /internal/session` and its receipt stream
are each one document about that session, so a room per session id is a node
change and not a missing link.

## What a session stops being able to do

A stop closes the session's boundary: nothing new is admitted or sent under it,
and a caller that names the id later re-handshakes into a session of its own. A
step already running finishes its receipts — an agent half-way through a corpus
keeps writing, and a PSI party finishes its round — because a receipt is evidence
of something that happened.

## What to read next

- **[Identity and authorization](identity-and-authorization.md)** — who signs
  what, what a receipt of a change records, and what `verify` proves about an
  authorization.
- **[Deploy your own organization](deploy-your-organization.md)** — the pack
  fields behind every door on this page.
- **[Verify a session yourself](verify-a-session.md)** — replay a session,
  including the boundary an officer applied in the middle of it.
