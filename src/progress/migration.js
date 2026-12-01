'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DEFAULT_PROFILE_PREFERENCES } = require('../config');
const { ProgressError, LIMITS, validateState } = require('./schema');
const { nextClock } = require('./merge');
const { readFileBounded } = require('./atomic-file');

const LOCAL = Object.freeze({ kind: 'local' });
const pending = new WeakMap();
const MAX_LEGACY_BYTES = LIMITS.PORTABLE_BODY_BYTES;

function recovery() { throw new ProgressError('local-recovery-required'); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

async function readLegacy(file, readFile) {
  try {
    const value = await readFile(file);
    if (!Buffer.isBuffer(value) || value.length > MAX_LEGACY_BYTES) recovery();
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    recovery();
  }
}
function parse(bytes) {
  if (bytes === null) return null;
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { recovery(); }
  if (!object(value)) recovery();
  return value;
}
function legacyProfile(foundBytes, settings, actor, name) {
  const found = parse(foundBytes);
  let ids = [];
  if (found !== null) {
    if (!Array.isArray(found.ids) || !found.ids.every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) recovery();
    ids = [...new Set(found.ids)];
  }
  const types = settings && Object.hasOwn(settings, 'enabledTypes') ? settings.enabledTypes : DEFAULT_PROFILE_PREFERENCES.enabledTypes;
  const hideFound = settings && Object.hasOwn(settings, 'hideFound') ? settings.hideFound : DEFAULT_PROFILE_PREFERENCES.hideFound;
  if (!Array.isArray(types) || !types.every(key => typeof key === 'string') || typeof hideFound !== 'boolean') recovery();
  const register = value => ({ value, clock: 1, actor });
  const profile = {
    name: register(name), region: register(''),
    enabledTypes: register([...new Set(types)].sort()), hideFound: register(hideFound),
    markers: Object.fromEntries(ids.map(id => [String(id), register(true)])),
  };
  return profile;
}

// Upstream 1.1.3+ uses a registry and one found file per profile. Its global
// filters apply to each migrated profile, and the original files stay in place.
async function readProfileRegistry(userData, reader) {
  const registry = parse(await readLegacy(path.join(userData, 'profiles.json'), reader));
  const profiles = new Map();
  if (registry) {
    if (!Array.isArray(registry.list) || registry.list.length > LIMITS.PROFILES) recovery();
    for (const profile of registry.list) {
      if (!object(profile) || typeof profile.id !== 'string' || !/^\d+$/.test(profile.id) ||
          typeof profile.name !== 'string' || profiles.has(profile.id)) recovery();
      profiles.set(profile.id, profile.name.trim());
    }
  }
  const files = await fs.readdir(userData);
  if (!profiles.size || files.includes('found.json')) {
    if (!profiles.has('1')) profiles.set('1', '');
  }
  for (const file of files) {
    const id = /^found-(\d+)\.json$/.exec(file)?.[1];
    if (id && !profiles.has(id)) profiles.set(id, '');
    if (profiles.size > LIMITS.PROFILES) recovery();
  }
  return { profiles, active: registry?.active, upstream: registry !== null || profiles.size > 1 };
}

async function migrate({ repository, userData, readFile, uuid = randomUUID }) {
  const identity = await repository.init();
  const before = await repository.load(LOCAL);
  if (before.migrationComplete) return before;
  const reader = readFile || (file => readFileBounded(file, MAX_LEGACY_BYTES, fs));
  const found = await readLegacy(path.join(userData, 'found.json'), reader);
  const settings = await readLegacy(path.join(userData, 'settings.json'), reader);
  const preferences = parse(settings);
  const legacy = await readProfileRegistry(userData, reader);
  const profiles = {};
  let selectedProfileId;
  for (const [id, name] of legacy.profiles) {
    const profileId = uuid();
    if (Object.hasOwn(profiles, profileId)) recovery();
    const bytes = id === '1' ? found : await readLegacy(path.join(userData, `found-${id}.json`), reader);
    profiles[profileId] = legacyProfile(bytes, preferences, identity.writerId, name || (legacy.upstream ? `Profile ${id}` : 'Local progress'));
    if (!selectedProfileId || id === legacy.active) selectedProfileId = profileId;
  }
  try { validateState({ namespace: 'appsample:gim:2', profiles }); } catch { recovery(); }
  await repository.preserveLegacyBackup({ found, settings });
  return repository.transact(LOCAL, draft => {
    if (draft.migrationComplete) return;
    // An incomplete migration is an uninitialized store; silently overwriting
    // preexisting canonical progress or colliding IDs would lose recovery data.
    if (Object.keys(draft.state.profiles).length !== 0) recovery();
    const clock = nextClock(draft.clock, draft.state);
    for (const profile of Object.values(profiles)) {
      for (const field of ['name', 'region', 'enabledTypes', 'hideFound']) profile[field].clock = clock;
      for (const marker of Object.values(profile.markers)) marker.clock = clock;
    }
    draft.state.profiles = profiles;
    draft.clock = clock;
    draft.selectedProfileId = selectedProfileId;
    draft.migrationComplete = true;
  });
}

/**
 * Import legacy files exactly once. Only ENOENT means absent; malformed/read
 * failures require local recovery, and source files are never modified. Raw
 * bytes are durably archived before one atomic profile/preferences/flag commit.
 * Concurrent callers on the owning repository share the same attempt. A failed
 * attempt may be retried; a completed flag prevents all later legacy reads.
 * @param {{repository:import('./repository').ProgressRepository,userData:string,readFile?:(file:string)=>Promise<Buffer>,uuid?:()=>string}} options
 * @returns {Promise<import('./schema').LocalEnvelope>}
 */
function migrateLegacy(options) {
  const repository = options.repository;
  if (pending.has(repository)) return pending.get(repository);
  const operation = migrate(options);
  pending.set(repository, operation);
  operation.then(() => pending.delete(repository), () => pending.delete(repository));
  return operation;
}

module.exports = { migrateLegacy };
