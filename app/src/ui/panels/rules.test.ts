import { describe, expect, it } from 'vitest';
import { ownKey, panelKey, returnTarget, tabAfter, toggled, type Layers } from './rules.ts';

const page: Layers = { open: null, dialog: false, chatBox: false, inPanel: false };
const open: Layers = { ...page, open: 'settings' };
const field = { tagName: 'INPUT', type: 'text' };
const slider = { tagName: 'INPUT', type: 'range' };

describe('keys', () => {
  it('H and S open, with no modifier and not while typing', () => {
    expect(panelKey({ key: 'h' }, page)).toBe('history');
    expect(panelKey({ key: 'S' }, page)).toBe('settings');
    expect(panelKey({ key: 's', ctrlKey: true }, page)).toBeNull();
    expect(panelKey({ key: 'h', metaKey: true }, page)).toBeNull();
    expect(panelKey({ key: 's', repeat: true }, page)).toBeNull();
    expect(panelKey({ key: 's', target: field }, page)).toBeNull();
    expect(panelKey({ key: 's', target: { tagName: 'SELECT' } }, open)).toBeNull();
    expect(panelKey({ key: 's', target: slider }, open)).toBe('settings'); // a slider takes no letters
  });

  it('Esc goes in order: a dialog, then a field, then the chat box, then the panel', () => {
    const esc = (at: Layers, target?: unknown) => panelKey({ key: 'Escape', target }, at);
    expect(esc({ ...open, dialog: true, chatBox: true })).toBeNull();
    expect(esc({ ...open, chatBox: true })).toBeNull(); // the chat box is closed first, by its owner
    expect(esc({ ...open, inPanel: true }, field)).toBe('leave');
    expect(esc(open, field)).toBeNull(); // typing in the chat box beside the panel
    expect(esc(open)).toBe('close');
    expect(esc(page)).toBeNull(); // nothing open: Chrome's (full screen)
  });

  it('the same key closes, the other switches', () => {
    expect(toggled(null, 'history')).toBe('history');
    expect(toggled('history', 'history')).toBeNull();
    expect(toggled('history', 'settings')).toBe('settings');
  });

  it('arrow keys move between the tabs, round the ends', () => {
    expect(tabAfter('ArrowRight', 'you')).toBe('subs');
    expect(tabAfter('ArrowRight', 'room')).toBe('you');
    expect(tabAfter('ArrowLeft', 'you')).toBe('room');
    expect(tabAfter('Home', 'storage')).toBe('you');
    expect(tabAfter('End', 'you')).toBe('room');
    expect(tabAfter('a', 'you')).toBeNull();
  });

  it('keeps a control’s own keys from the player, and no others', () => {
    for (const key of [' ', 'Enter', 'ArrowLeft', 'ArrowUp', 'Home']) expect(ownKey(key), key).toBe(true);
    for (const key of ['Escape', 'h', 's', 'f', 'Tab']) expect(ownKey(key), key).toBe(false);
  });
});

describe('focus', () => {
  const el = (isConnected = true) => ({ isConnected, focus: () => {} });

  it('returns to what opened the panel, or to its button when that is gone', () => {
    const [opener, button] = [el(), el()];
    expect(returnTarget(opener, [button])).toBe(opener);
    expect(returnTarget(el(false), [button])).toBe(button);
    expect(returnTarget(null, [button])).toBe(button);
    expect(returnTarget(null, [null])).toBeNull();
  });
});
