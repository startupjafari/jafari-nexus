import type { ReactNode } from 'react';

import { PageHeader as KitPageHeader } from '../shared/ui/page-header';

/**
 * StudentHub's page header band (sidebar surface, bottom rule) for a section,
 * `--header-height` tall (44 px; comfortable density 48 px).
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  tabs,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  tabs?: ReactNode;
}) {
  return (
    <KitPageHeader
      title={title}
      subtitle={subtitle}
      tabs={tabs}
      actions={actions}
      bleed={false}
      className="min-h-(--header-height) shrink-0"
    />
  );
}
