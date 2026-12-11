import { createContext } from 'preact';
import { useContext } from 'preact/hooks';

/**
 * Whether the tab a component sits in is the one on screen. The wall keeps
 * every tab it has shown mounted, hidden while another shows (App.tsx), so
 * switching back costs no rebuild; work that matters only on screen (a view
 * widening the calendar's fetch window) waits for it. Anywhere else (the
 * phone) it is true.
 */
export const TabActive = createContext(true);

export const useTabActive = () => useContext(TabActive);
