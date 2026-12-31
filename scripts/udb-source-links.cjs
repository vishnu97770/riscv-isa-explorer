/*
 * Which repository, commit and path each synced UDB file came from, as a link.
 *
 * The sync used to put the official repository's address in front of whatever
 * commit it was given. Run over a fork, that produced links to files the
 * official commit does not have, or has in another version. Opening the link
 * does not reveal it: GitHub serves a fork's commits under the official
 * address too. So a link is written only when Git says the commit holds the
 * same contents as the file that was read.
 *
 * See docs/udb-source-links.md.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');
const { git, gitEnv } = require('./kernel-git.mjs');

const OFFICIAL_REPO = 'riscv/riscv-unified-db';
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const FORK_ARG = /^([\w.-]+\/[\w.-]+)@([0-9a-f]{40})$/;

const tryGit = (root, args) => {
  try {
    return git(root, args).trim();
  } catch {
    return null;
  }
};

/** True when `root` is itself a checkout, not a plain folder inside another one. */
function isCheckout(root) {
  const top = tryGit(root, ['rev-parse', '--show-toplevel']);
  return Boolean(top) && fs.realpathSync(top) === fs.realpathSync(root);
}

/** path -> blob id for every file of a commit, or null if the checkout lacks it. */
function blobsAt(root, commit) {
  if (tryGit(root, ['cat-file', '-e', `${commit}^{commit}`]) === null) return null;
  const blobs = new Map();
  for (const line of git(root, ['ls-tree', '-r', '-z', commit, '--', 'spec']).split('\0')) {
    const [meta, file] = line.split('\t');
    if (file) blobs.set(file, meta.split(' ')[2]);
  }
  return blobs;
}

/** path -> blob id of the files as they are on disk, committed or not. */
function blobsOnDisk(root, files) {
  const ids = execFileSync('git', ['-C', root, 'hash-object', '--stdin-paths'], {
    encoding: 'utf8',
    input: files.map((file) => `${file}\n`).join(''),
    env: gitEnv(),
  });
  return new Map(ids.split('\n').map((id, i) => [files[i], id]));
}

/**
 * The GitHub fork whose branches have `commit` when no official branch does, or
 * null. Without remote branches to go by, as in CI's checkout, it is null.
 */
function onlyInFork(root, commit) {
  const refs = tryGit(root, [
    'for-each-ref',
    `--contains=${commit}`,
    '--format=%(refname:lstrip=2)',
    'refs/remotes',
  ]);
  const remotes = (tryGit(root, ['remote']) || '').split('\n').filter(Boolean);
  const repos = remotes
    .filter((remote) => (refs || '').split('\n').some((ref) => ref.startsWith(`${remote}/`)))
    .map((remote) => tryGit(root, ['remote', 'get-url', remote]) || '')
    .map((url) => url.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/)?.[1])
    .filter(Boolean);
  const official = (repo) => /^riscv(-software-src)?\/riscv-unified-db$/i.test(repo);
  return repos.some(official) ? null : (repos[0] ?? null);
}

/**
 * Links for `files`, which are paths relative to `root` with forward slashes.
 *
 * `revision` is the official commit, and the checkout's HEAD by default. `fork`
 * is `<owner>/<repo>@<commit>`: files the official commit does not have in this
 * version are then linked there.
 *
 * Returns { links, warnings }. `links` maps a path to its link, to null when no
 * commit has the file as read, and has no entry when nothing is known about it.
 * Throws when a link would be wrong, or when `fork` is given and a file is in
 * neither commit.
 */
function sourceLinks({ root, files, revision, fork }) {
  const none = (reason) => ({
    links: new Map(),
    warnings: [`${reason}; no source links written, and existing ones are left as they are`],
  });
  const forking = fork !== undefined;
  const [, forkRepo, forkCommit] = fork?.match(FORK_ARG) ?? [];
  if (forking && !forkRepo) {
    throw new Error('expected --fork=<owner>/<repo>@<commit>, with the full 40-digit commit');
  }
  if (forking && !FULL_COMMIT.test(revision ?? '')) {
    throw new Error('--fork also needs --revision=<the full official commit the fork is based on>');
  }

  const checkout = isCheckout(root);
  const commit = revision || (checkout ? tryGit(root, ['rev-parse', 'HEAD']) : null);
  if (!commit) return none(`${root} is not a Git checkout and no --revision was given`);
  if (!FULL_COMMIT.test(commit)) return none(`--revision=${commit} is not a full 40-digit commit`);

  const url = (repo, at, file) => `https://github.com/${repo}/blob/${at}/${file}`;
  if (!checkout) {
    if (forking) throw new Error(`--fork needs a Git checkout to compare with; ${root} is not one`);
    // An exported tree: nothing to compare with, so the caller's word is taken.
    return {
      links: new Map(files.map((file) => [file, url(OFFICIAL_REPO, commit, file)])),
      warnings: [],
    };
  }

  const official = blobsAt(root, commit);
  if (!official) {
    if (forking) throw new Error(`the official commit ${commit} is not in ${root}; fetch it first`);
    return none(`commit ${commit} is not in ${root}`);
  }
  const owner = onlyInFork(root, commit);
  if (owner) {
    const reason = `commit ${commit} is on a branch of ${owner} and on none of ${OFFICIAL_REPO}`;
    if (forking) throw new Error(`${reason}; --revision must be the official commit`);
    return none(`${reason} (see --fork in docs/udb-source-links.md)`);
  }
  const forked = forking ? blobsAt(root, forkCommit) : null;
  if (forking && !forked) {
    throw new Error(`the fork commit ${forkCommit} is not in ${root}; fetch it first`);
  }

  const disk = blobsOnDisk(root, files);
  const links = new Map();
  for (const file of files) {
    const blob = disk.get(file);
    if (official.get(file) === blob) links.set(file, url(OFFICIAL_REPO, commit, file));
    else if (forked?.get(file) === blob) links.set(file, url(forkRepo, forkCommit, file));
    else links.set(file, null);
  }
  const unknown = files.filter((file) => links.get(file) === null);
  if (forking && unknown.length) {
    throw new Error(`not in either commit as read from ${root}:\n  ${unknown.join('\n  ')}`);
  }
  return {
    links,
    warnings: unknown.map((file) => `${file} is not in ${commit} as read; it gets no source link`),
  };
}

/**
 * Which source each of `files` came from, for the data files that name their
 * sources once and refer to them per record.
 *
 * Returns { sources, generatedFrom, origin, link }:
 *   sources        `udb`, the official baseline, and `udb-fork` if `fork` is given
 *   generatedFrom  the repository and commit that were read
 *   origin(file)   the key in `sources` whose commit has the file as it was read
 *   link(file)     the link to it there
 *
 * Throws, so that nothing is written, when a file cannot be credited to either.
 * Only a folder without Git data and without `revision` is let through: its
 * commit is recorded as "unknown".
 */
function attribute({ root, files, revision, fork }) {
  if (!revision && fork === undefined && !isCheckout(root)) {
    const unknown = { repo: OFFICIAL_REPO, commit: 'unknown' };
    return {
      sources: { udb: unknown },
      generatedFrom: unknown,
      origin: () => 'udb',
      link: () => null,
    };
  }
  const { links, warnings } = sourceLinks({ root, files, revision, fork });
  if (files.some((file) => !links.get(file))) {
    throw new Error(`cannot tell where the data came from:\n  ${warnings.join('\n  ')}`);
  }
  const [, forkRepo, forkCommit] = fork?.match(FORK_ARG) ?? [];
  const official = {
    repo: OFFICIAL_REPO,
    commit: revision || git(root, ['rev-parse', 'HEAD']).trim(),
  };
  const forked = forkRepo ? { repo: forkRepo, commit: forkCommit } : null;
  const inFork = (file) =>
    forked && links.get(file)?.startsWith(`https://github.com/${forkRepo}/blob/${forkCommit}/`);
  return {
    sources: { udb: official, ...(forked ? { 'udb-fork': forked } : {}) },
    generatedFrom: forked ?? official,
    origin: (file) => (inFork(file) ? 'udb-fork' : 'udb'),
    link: (file) => links.get(file) ?? null,
  };
}

/** The --revision= and --fork= options, which every UDB sync takes alike. */
function sourceOptions(args) {
  const value = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  return { revision: value('revision'), fork: value('fork') };
}

module.exports = { sourceLinks, attribute, sourceOptions, OFFICIAL_REPO };
