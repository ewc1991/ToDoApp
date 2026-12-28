import { describe, it, expect } from 'vitest';
import {
  childFolders, folderPath, descendantIds, inboxNotes, folderOptions, nextFolderIndex,
} from './projectUtils.js';

const f = (id, parentId = null, sortIndex = 0, name = id) => ({ id, parentId, sortIndex, name });

const tree = [
  f('work', null, 1),
  f('home', null, 0),
  f('clientA', 'work', 0),
  f('clientB', 'work', 1),
  f('specs', 'clientA', 0),
];

describe('childFolders', () => {
  it('returns top-level folders in sortIndex order', () => {
    expect(childFolders(tree).map(p => p.id)).toEqual(['home', 'work']);
  });
  it('returns the children of a folder', () => {
    expect(childFolders(tree, 'work').map(p => p.id)).toEqual(['clientA', 'clientB']);
  });
  it('lifts a folder whose parent is missing to the top level', () => {
    const orphan = [...tree, f('lost', 'gone', 5)];
    expect(childFolders(orphan).map(p => p.id)).toEqual(['home', 'work', 'lost']);
  });
});

describe('folderPath', () => {
  it('walks from the top level down', () => {
    expect(folderPath(tree, 'specs').map(p => p.id)).toEqual(['work', 'clientA', 'specs']);
  });
  it('survives a cycle', () => {
    const loop = [f('a', 'b'), f('b', 'a')];
    // The lowest id counts as top level, as on the page.
    expect(folderPath(loop, 'b').map(p => p.id)).toEqual(['a', 'b']);
    expect(folderPath(loop, 'a').map(p => p.id)).toEqual(['a']);
  });
});

describe('descendantIds', () => {
  it('includes the folder and everything under it', () => {
    expect([...descendantIds(tree, 'work')].sort()).toEqual(['clientA', 'clientB', 'specs', 'work']);
  });
});

describe('inboxNotes', () => {
  it('keeps unfiled notes and notes whose folder is gone', () => {
    const notes = [{ id: 1 }, { id: 2, projectId: 'work' }, { id: 3, projectId: 'gone' }];
    expect(inboxNotes(notes, tree).map(n => n.id)).toEqual([1, 3]);
  });
});

describe('folderOptions', () => {
  it('flattens the tree with depth', () => {
    expect(folderOptions(tree).map(o => `${o.depth}:${o.id}`))
      .toEqual(['0:home', '0:work', '1:clientA', '2:specs', '1:clientB']);
  });
  it('leaves out a folder and its subtree', () => {
    expect(folderOptions(tree, 'clientA').map(o => o.id)).toEqual(['home', 'work', 'clientB']);
  });
});

describe('nextFolderIndex', () => {
  it('is one past the largest sibling index', () => {
    expect(nextFolderIndex(tree, 'work')).toBe(2);
    expect(nextFolderIndex(tree, 'specs')).toBe(0);
  });
});

describe('folders moved into each other', () => {
  it('stay reachable, each exactly once', () => {
    const loop = [{ id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' }, { id: 'c', name: 'C', parentId: 'b' }]
    expect(childFolders(loop).map(p => p.id)).toEqual(['a'])
    expect(folderOptions(loop).map(o => o.id)).toEqual(['a', 'b', 'c'])
    // Deleting the inner folder must not take the one it is shown inside.
    expect([...descendantIds(loop, 'b')]).toEqual(['b', 'c'])
    expect(folderPath(loop, 'c').map(p => p.id)).toEqual(['a', 'b', 'c'])
  })
})
