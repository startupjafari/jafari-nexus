import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** Picks an option of a `Choice` (Radix Select) by its visible text. */
export async function choose(user: UserEvent, trigger: HTMLElement, option: string | RegExp) {
  await user.click(trigger);
  const list = await screen.findByRole('listbox');
  await user.click(within(list).getByRole('option', { name: option }));
}
