import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, describe, expect, it } from 'vitest';

import { IpcError } from '../ipc/errors';
import {
  confirmAction,
  confirmDestructive,
  nativeConfirmPayload,
  setConfirmHandlerForTesting,
  type ConfirmRequest,
} from './confirm';
import { setOsForTesting } from './platform';

function answer(pressed: unknown) {
  const calls: { cmd: string; args: unknown }[] = [];
  mockIPC((cmd, args) => {
    calls.push({ cmd, args });
    return pressed;
  });
  return calls;
}

const remove: ConfirmRequest = {
  kind: 'destructive',
  title: 'Удалить группу «Прод»?',
  message: 'Подключения останутся без группы.',
  action: 'Удалить',
};

afterEach(() => {
  setOsForTesting(null);
  setConfirmHandlerForTesting(null);
});

describe('native payload per OS', () => {
  it('macOS: title bold, action first (trailing, default), Cancel second', () => {
    expect(nativeConfirmPayload(remove, 'macos')).toEqual({
      title: 'Удалить группу «Прод»?',
      message: 'Подключения останутся без группы.',
      kind: 'warning',
      buttons: { OkCancelCustom: ['Удалить', 'Отмена'] },
    });
  });

  it('Windows: app name as caption, question in the body, action leftmost', () => {
    expect(nativeConfirmPayload(remove, 'windows')).toEqual({
      title: 'Jafari Terminal',
      message: 'Удалить группу «Прод»?\n\nПодключения останутся без группы.',
      kind: 'warning',
      buttons: { OkCancelCustom: ['Удалить', 'Отмена'] },
    });
    expect(nativeConfirmPayload({ ...remove, message: undefined }, 'windows').message).toBe(
      'Удалить группу «Прод»?',
    );
  });

  it('Linux: GTK lays buttons out as added, so Cancel goes first', () => {
    expect(nativeConfirmPayload(remove, 'linux').buttons).toEqual({
      OkCancelCustom: ['Отмена', 'Удалить'],
    });
    expect(nativeConfirmPayload({ ...remove, message: undefined }, 'linux').message).toBe('');
  });

  it('a plain question is informational and may rename Cancel', () => {
    const p = nativeConfirmPayload(
      { kind: 'action', title: 'Открыть?', action: 'Открыть', cancel: 'Не сейчас' },
      'macos',
    );
    expect(p.kind).toBe('info');
    expect(p.buttons).toEqual({ OkCancelCustom: ['Открыть', 'Не сейчас'] });
  });
});

describe('confirmDestructive / confirmAction', () => {
  it('asks through plugin:dialog|message and is true only for the action label', async () => {
    setOsForTesting('macos');
    const calls = answer('Удалить');
    await expect(
      confirmDestructive({ title: remove.title, message: remove.message, action: 'Удалить' }),
    ).resolves.toBe(true);
    expect(calls).toEqual([
      { cmd: 'plugin:dialog|message', args: nativeConfirmPayload(remove, 'macos') },
    ]);
  });

  it('Cancel, Esc and closing the alert all count as no', async () => {
    for (const pressed of ['Отмена', 'Cancel', 'Ok', null]) {
      answer(pressed);
      await expect(confirmDestructive({ title: 'x', action: 'Удалить' })).resolves.toBe(false);
    }
  });

  it('on Linux the reversed buttons still mean the same answer', async () => {
    setOsForTesting('linux');
    answer('Удалить');
    await expect(confirmDestructive({ title: 'x', action: 'Удалить' })).resolves.toBe(true);
    answer('Отмена');
    await expect(confirmDestructive({ title: 'x', action: 'Удалить' })).resolves.toBe(false);
  });

  it('confirmAction sends an informational alert', async () => {
    setOsForTesting('windows');
    const calls = answer('Переподключить');
    await expect(
      confirmAction({ title: 'Переподключить все?', action: 'Переподключить' }),
    ).resolves.toBe(true);
    expect(calls[0]?.args).toMatchObject({
      kind: 'info',
      buttons: { OkCancelCustom: ['Переподключить', 'Отмена'] },
    });
  });

  it('a plugin failure becomes an IpcError', async () => {
    mockIPC(() => {
      throw 'dialog.message not allowed';
    });
    const err = await confirmDestructive({ title: 'x', action: 'Удалить' }).catch((e) => e);
    expect(err).toBeInstanceOf(IpcError);
  });

  it('the test hook answers instead of the native alert', async () => {
    const calls = answer('Удалить');
    const seen: ConfirmRequest[] = [];
    setConfirmHandlerForTesting((req) => {
      seen.push(req);
      return false;
    });
    await expect(confirmDestructive({ title: 'x', action: 'Удалить' })).resolves.toBe(false);
    expect(seen).toEqual([{ kind: 'destructive', title: 'x', action: 'Удалить' }]);
    expect(calls).toEqual([]);
    setConfirmHandlerForTesting(async () => true);
    await expect(confirmAction({ title: 'y', action: 'Да' })).resolves.toBe(true);
  });
});
