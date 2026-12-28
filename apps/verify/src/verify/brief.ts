import type { PackPeer } from '@cohort-agent/peer-attestation';
import type { LoadedTrust } from './trust.js';

/**
 * The words and the measurements the default form of `verify` is written in (SUP-1287).
 *
 * The transcript has two forms and they answer different questions. `--verbose` and `--json` are
 * read by somebody checking a bundle: every value in full, every exchange, every root. The default
 * form is read from across a room off a 1920x1080 frame, so it is held to 24 lines of 100
 * characters — and the budget is met by saying the same thing in fewer words, never by dropping a
 * claim. This module is where "fewer words" is defined once instead of in ten steps.
 */

/** The frame's budget: `SceneFrame` is 1920x1080 and hides what does not fit. */
export const CAMERA_LINES = 24;
export const CAMERA_COLUMNS = 100;

/** A deployment digest, as the default form prints it. */
export const DIGEST_CHARS = 12;

/** An exchange hash, span id, `jti`, PSI run or key id, as the default form prints it. */
export const HANDLE_CHARS = 8;

/**
 * The first characters of a machine value, with nothing appended.
 *
 * No ellipsis and no grouping: a value on a terminal gets copied, and `45ef61b52212…` pastes into
 * a search box as something no bundle contains. The dashboard groups digits for reading; the
 * terminal keeps them copyable, and the full value is one `--verbose` away.
 */
export function short(value: string, characters: number): string {
  return value.slice(0, characters);
}

/**
 * A span id, exchange hash, `jti`, PSI run, key id or TLS fingerprint, as the default form prints it.
 *
 * Written once rather than in the two dozen places a failure names one (SUP-1289): the length these
 * agree on is what lets a reader of the frame see that two lines are about the same span. The
 * `sha256/` a receipt prefixes a base64url digest with is dropped first — it is the same seven
 * characters on every value, so keeping it would leave one character of the digest itself.
 */
export function handle(value: string): string {
  return short(value.replace(/^sha256\//, ''), HANDLE_CHARS);
}

/** A deployment digest, as the default form prints it. Longer than a handle, by the same rule. */
export function digestHandle(value: string): string {
  return short(value.replace(/^sha256\//, ''), DIGEST_CHARS);
}

/** How wide a line is on screen, in characters rather than in UTF-16 units. */
export function widthOf(text: string): number {
  return [...text].length;
}

/**
 * One name per party on screen.
 *
 * Three names for the same node — `lab-a`, `lab-a.conf-apps.superprotocol.dev` and "Lab A" — read
 * as three parties to anybody who does not already know the deployment. The default form uses the
 * display name every time, and the display name is not this tool's invention: it travels in the
 * peer entry of an officer-signed pack, approved with the rest of it (SUP-1249). A party no pack
 * names keeps the name its receipts use, because inventing one here would be worse.
 */
export class DisplayNames {
  private readonly byHost: ReadonlyMap<string, string>;

  constructor(
    trusts: readonly LoadedTrust[],
    private readonly hosts: ReadonlyMap<string, string>,
  ) {
    const byHost = new Map<string, string>();
    for (const peer of trusts.flatMap((trust) => trust.peers as readonly PackPeer[])) {
      if (peer.displayName.length > 0 && !byHost.has(peer.hostname)) byHost.set(peer.hostname, peer.displayName);
    }
    this.byHost = byHost;
  }

  ofHost(hostname: string): string {
    return this.byHost.get(hostname) ?? hostname;
  }

  ofNode(node: string): string {
    const hostname = this.hosts.get(node);
    return hostname === undefined ? node : (this.byHost.get(hostname) ?? node);
  }

  /** The width every name in this bundle fits in, so a column of them lines up. */
  get nodeWidth(): number {
    let width = 0;
    for (const node of this.hosts.keys()) width = Math.max(width, widthOf(this.ofNode(node)));
    return width;
  }

  /**
   * A node and the machine it ran on: `Pharma pharma.conf-apps.superprotocol.dev`.
   *
   * The hostname appears exactly once per node in the default form, on that node's evidence line,
   * and it is never shortened — it is the one value a reader types into a browser to fetch the
   * node's own part of the bundle, and half of it fetches nothing. Everywhere else the node is its
   * display name alone.
   */
  address(node: string): string {
    const name = column(this.ofNode(node), this.nodeWidth);
    const hostname = this.hosts.get(node);
    return hostname === undefined ? name : column(`${name} ${hostname}`, this.addressWidth);
  }

  /** The width every `address` fits in, so the fact after it keeps its column too. */
  get addressWidth(): number {
    let width = 0;
    for (const hostname of this.hosts.values()) width = Math.max(width, this.nodeWidth + 1 + widthOf(hostname));
    return width;
  }
}

/** A name in a column of names, so the mark and the fact after it each keep their own. */
export function column(text: string, width: number): string {
  return text.padEnd(width + text.length - widthOf(text));
}

/**
 * A refusal in the words the engine used, short enough to film.
 *
 * The reason a receipt records is written for the party that was refused: `digest.not-approved`,
 * or a Cedar diagnostic with the probe that produced it in front of it. What belongs on camera is
 * the clause itself — "forbidden by within-passport-ceiling" — so the last statement of a reason
 * is the one kept, a dotted code becomes words, and the sentence joins the line after an em dash.
 * Every reason stays whole in `--verbose` and `--json`.
 */
export function refusalWords(reason: string): string {
  const last = reason.split(': ').at(-1)?.trim() ?? reason;
  const stripped = last.replace(/\.$/, '');
  // A code is one token and reads as words; a sentence keeps its hyphens, because the clause in it
  // is a policy id a reader greps the repository for.
  const words = stripped.includes(' ') ? stripped : stripped.replace(/[._-]/g, ' ');
  return /^[A-Z][a-z]/.test(words) ? `${words.charAt(0).toLowerCase()}${words.slice(1)}` : words;
}

/**
 * The fold a node's "nothing of it was re-checked" claim belongs to.
 *
 * Two steps write into it: step 2 folds its "no evidence bundle, and none was required" line away,
 * and step 3 is where the sentence is actually printed, because on a frame the absent evidence and
 * the absent observation are one fact about one node (SUP-1287). Naming the fold is what keeps the
 * fold honest — step 3 has to emit the carrier for every node it is true of, whatever became of
 * that node's identity document, and the suite checks that it did (SUP-1289).
 */
export function nothingRechecked(node: string): string {
  return `nothing-rechecked:${node}`;
}

/** `6 roots`, `1 root`: a count on camera is read aloud, and `root(s)` is not a word. */
export function plural(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * A line trimmed to the frame, with the trailing words it could not keep marked.
 *
 * Used for prose only. A machine value is shortened at the place that prints it, to a length the
 * reader can rely on; prose is cut at the end, where an ellipsis says there is more to read in
 * `--verbose`.
 */
export function fit(line: string, columns = CAMERA_COLUMNS - 2): string {
  const characters = [...line];
  if (characters.length <= columns) return line;
  return `${characters
    .slice(0, columns - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * A node's evidence line, built to the frame rather than hoped to fit.
 *
 * The three facts a sceptic came for are the signer binding, the pinned root and the approved
 * digest — but the root is pinned once per cloud and the clause read the same on all four lines, so
 * it is stated once for the run and the per-node line carries the two that differ (Design Engineer,
 * review of PR #35). What is left still has to fit beside a hostname nobody controls the length of:
 * `clinic-board.conf-apps.superprotocol.dev` is 40 characters and
 * `cohort-dev-s3-console.conf-apps.superprotocol.dev` is 49, against the 34 of the hostnames this
 * repository's own suite happens to use.
 *
 * So the line gives up a word before it gives up a hostname or a second line: the binding is "a
 * hardware-bound signer" where there is room for the noun and "hardware-bound" where there is not.
 * The address is padded to the widest in the bundle, so whichever wording a bundle lands on, every
 * node lands on the same one and the column stays a column.
 */
export function evidenceLine(args: {
  /** `Pharma pharma.conf-apps.superprotocol.dev`, padded by `DisplayNames.address`. */
  address: string;
  hardwareBound: boolean;
  /** The digest in full; the line shortens it. */
  digest: string;
  columns?: number;
}): string {
  const columns = (args.columns ?? CAMERA_COLUMNS) - 2; // the mark and its space
  const digest = `digest ${short(args.digest, DIGEST_CHARS)}`;
  const spelled = `${args.address}  ${args.hardwareBound ? 'hardware-bound signer' : 'signer not hardware-bound'}, ${digest}`;
  if (widthOf(spelled) <= columns) return spelled;
  return `${args.address}  ${args.hardwareBound ? 'hardware-bound' : 'not hardware-bound'}, ${digest}`;
}

/**
 * The enumerations of the pass block, in the order they give way to a frame (SUP-1290).
 *
 * A pass line is one of two things. A **single claim** — the pinned roots, the span signatures,
 * Cedar, the passport chains, the PSI hash — is already a count and a whole category of check: lose
 * it and the frame carries no trace that the category was ever run. An **enumeration** is a set of
 * instances, and there the instances are cheap while the *set* is the information: four node lines,
 * seven pair-of-parties lines.
 *
 * Cutting an enumeration from the end is the one thing a frame must not do. Drop the last three of
 * the Clinic's seven exchanges and what is left is four, every one of them Clinic sending — so a
 * sceptic counts them, sees nobody answering, and reads "the return direction was never checked" off
 * a frame where it holds. A partial enumeration reads as a complete one (Design Engineer, review of
 * PR #37).
 *
 * So an enumeration folds **whole**, to its own count, before any single claim gives way: the
 * exchanges first, then the nodes, and only once both have folded does the counted line appear — by
 * which point it is standing in for whole categories of check, which is exactly the case a reader
 * has to be told about.
 */
export const FOLD_ORDER = ['exchanges', 'nodes'] as const;

export type Enumeration = (typeof FOLD_ORDER)[number];

/** The verdicts an exchange ends on, in the order the collapsed line counts them out. */
const VERDICTS = ['ADMITTED', 'DECLINED', 'BLOCKED'] as const;

/**
 * The seven pair-of-parties lines as one: `7 exchanges replayed: 4 ADMITTED, 2 DECLINED, 1 BLOCKED`.
 *
 * A claim rather than an ellipsis, and the claim the enumeration was making: every exchange the
 * session recorded was replayed, and these are the answers it came out with. Which pair said what is
 * one `--verbose` away. A verdict no exchange ended on is not listed — `0 BLOCKED` on a frame reads
 * as a column heading rather than as a count.
 */
export function exchangesLine(verdicts: readonly string[]): string {
  const seen = [...VERDICTS, ...verdicts.filter((verdict) => !VERDICTS.includes(verdict as (typeof VERDICTS)[number]))];
  const counted = [...new Set(seen)]
    .map((verdict) => [verdict, verdicts.filter((candidate) => candidate === verdict).length] as const)
    .filter(([, count]) => count > 0)
    .map(([verdict, count]) => `${count} ${verdict}`);
  return `${plural(verdicts.length, 'exchange')} replayed: ${counted.join(', ')}`;
}

/**
 * The per-node evidence lines as one: `4 nodes, hardware-bound signers, one digest 45ef61b52212`.
 *
 * The same three facts the lines it stands for carry — how many nodes, whether their signers are
 * bound to measured hardware, and which digest was approved — said of the set instead of of each
 * node. A bundle whose nodes disagree says so: a signer that is not hardware-bound and a second
 * approved digest are both the kind of thing a collapsed line may not round off.
 */
export function nodesLine(nodes: readonly { hardwareBound: boolean; digest: string }[]): string {
  const bound = nodes.filter((node) => node.hardwareBound).length;
  const signers =
    bound === nodes.length ? 'hardware-bound signers' : `${bound} of ${nodes.length} signers hardware-bound`;
  const digests = [...new Set(nodes.map((node) => node.digest))];
  const approved =
    digests.length === 1
      ? `one digest ${digestHandle(digests[0] as string)}`
      : plural(digests.length, 'approved digest');
  return `${plural(nodes.length, 'node')}, ${signers}, ${approved}`;
}
