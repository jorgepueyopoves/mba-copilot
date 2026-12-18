'use client';

import { useSyncExternalStore } from 'react';

type Layout = 'classic' | 'modern';
type Theme = 'system' | 'light' | 'dark';

const preferenceEvent = 'copilot-appearance';

function subscribe(notify: () => void) {
  window.addEventListener(preferenceEvent, notify);
  return () => window.removeEventListener(preferenceEvent, notify);
}

export function useWorkspaceLayout(): Layout {
  return useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.layout === 'modern' ? 'modern' : 'classic',
    () => 'classic',
  );
}

function savePreference(name: 'layout' | 'theme', value: Layout | Theme) {
  const root = document.documentElement;
  root.dataset[name] = value;
  if (name === 'theme') {
    root.dataset.color = value === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : value;
  }
  try {
    localStorage.setItem(`mba-copilot:${name}`, value);
  } catch {
    // The preference still applies for this visit.
  }
  window.dispatchEvent(new Event(preferenceEvent));
}

export default function AppearanceControls() {
  const layout = useWorkspaceLayout();
  const theme = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.theme ?? 'system',
    () => 'system',
  );

  return (
    <div className="appearance-controls flex items-center gap-2">
      <select
        aria-label="Interface layout"
        value={layout}
        onChange={(event) => savePreference('layout', event.target.value as Layout)}
      >
        <option value="classic">Classic</option>
        <option value="modern">Modern Workspace</option>
      </select>
      <select
        aria-label="Color theme"
        value={theme}
        onChange={(event) => savePreference('theme', event.target.value as Theme)}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </div>
  );
}
