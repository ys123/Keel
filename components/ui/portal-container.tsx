'use client';

import { createContext, useContext } from 'react';

// Review of batch 11: in the browser's real full screen (element.requestFullscreen) only the full-screen element and
// what is inside it is drawn. Popovers, sheets and (i) tips portal to document.body by default, so on the watch page in
// full screen the mode menu, layers, markers, grid source and shortcut list opened invisibly. WatchWorkspace provides
// its panel here while it is full screen; the portals in components/ui read it (null = document.body as before).
export const PortalContainer = createContext<HTMLElement | null>(null);
export const usePortalContainer = () => useContext(PortalContainer) ?? undefined;
