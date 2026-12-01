import { useEffect } from 'react';

import { showTransfers } from './openSftp';

/**
 * @deprecated The «Файлы» section is gone: SFTP opens in a tab bound to an
 * SSH session (`openSftpTab`). This stays only while the app still routes the
 * legacy `'files'` view here: it shows the SFTP tab with the transfers
 * instead. Delete it once nothing opens `'files'`.
 */
export function FilesView() {
  useEffect(() => showTransfers(), []);
  return null;
}
