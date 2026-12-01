/// <reference types="jest" />

import { isSyncLocked, readSyncLockedProjects } from '../../utils/sync-write-lock';

describe('readSyncLockedProjects', () => {
  it('reads the blocked ids, upper-cased', () => {
    expect(readSyncLockedProjects({ isBlocking: true, projectIds: ['abc', 'Def'] })).toEqual([
      'ABC',
      'DEF',
    ]);
  });

  it('reads none from a snapshot that is not blocking', () => {
    expect(readSyncLockedProjects({ isBlocking: false, projectIds: ['abc'] })).toEqual([]);
  });

  it.each([
    ['undefined', undefined],
    ['a string', 'abc'],
    ['an object missing its ids', { isBlocking: true }],
    ['an object missing its flag', { projectIds: ['abc'] }],
    ['ids that are not an array', { isBlocking: true, projectIds: 'abc' }],
  ])('reads none from %s', (_case, snapshot) => {
    expect(readSyncLockedProjects(snapshot)).toEqual([]);
  });

  it('skips ids that are not strings', () => {
    expect(readSyncLockedProjects({ isBlocking: true, projectIds: ['abc', 7] })).toEqual(['ABC']);
  });
});

describe('isSyncLocked', () => {
  it('matches a project ignoring case', () => {
    expect(isSyncLocked(['ABC'], 'abc')).toBe(true);
  });

  it('does not match a project left out', () => {
    expect(isSyncLocked(['ABC'], 'def')).toBe(false);
  });
});
