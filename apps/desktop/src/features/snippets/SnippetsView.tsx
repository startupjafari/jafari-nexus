import { useEffect } from 'react';

import { useUi } from '../../stores/ui';
import { requestNewSnippet, showSnippetsPane } from './paneStore';

/**
 * The former «Сниппеты» section. Snippets live in the pane next to the
 * terminal now (`SnippetsPane`); whatever still opens the `snippets` view (a
 * section key, a «create snippet» request) gets that pane instead. Delete this
 * file together with the `snippets` route in App.tsx.
 */
export function SnippetsView() {
  useEffect(() => {
    if (useUi.getState().pendingCreate === 'snippet') {
      useUi.setState({ pendingCreate: null });
      requestNewSnippet();
    } else showSnippetsPane();
  }, []);
  return null;
}
